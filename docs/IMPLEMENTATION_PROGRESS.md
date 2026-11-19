# Obsera 구현 진행 상황

작업 브랜치는 `feat/obsera-mvp`다. 작업 시작 시 추적되지 않은 NestJS/Vue 스타터와 잠금 파일을 보존했다. 기존 개발 MySQL 8.0.46 볼륨을 확인했고, 별도 Compose 프로젝트와 테스트 스키마에서 Docker 실행을 검증했다.

| Phase | 구현 범위 | 주요 위치 |
|---|---|---|
| 1 | npm workspaces, 환경 검증, MySQL 연결, 마이그레이션, 공통 오류·DTO, Swagger 및 Health | `apps/api/src/config`, `database`, `main.ts` |
| 2 | 가입 트랜잭션, 개인 조직과 기본 프로젝트, FREE 정책, JWT, Refresh Rotation과 재사용 감지, 역할 접근 제어, 비밀번호 변경 | `apps/api/src/auth`, `organizations` |
| 3 | URL 정규화, 테넌트별 중복 방지, 동시 등록 잠금, 기본 모니터 4종 예약, 목록·상세·설정 | `apps/api/src/domains`, `monitors` |
| 4 | HTTP, TLS, DNS, RDAP 검사, 공개 주소 검사 및 연결 고정, MySQL 워커 리스, 검사 이력 | `apps/api/src/checks` |
| 5 | 유형별 상태 머신, 장애 생성·복구 중복 제약, 상태 및 DNS 변경 이력 | `apps/api/src/checks/worker.ts`, `dashboard` |
| 6 | Discord 채널, AES-GCM 저장, 연결 테스트, Outbox, 429 대기와 재시도, 발송 이력 | `apps/api/src/notifications` |
| 7 | 로그인, 가입, 대시보드, 도메인 목록·등록·상세, ECharts, 장애 및 알림 이력, 계정 | `apps/web/src` |
| 8 | Socket.IO 조직 Room과 REST 폴링, 시간별 Rollup 및 보존, GitHub Actions, Compose와 Caddy | `apps/api/src/realtime`, `metrics`, `.github/workflows/ci.yml`, `infra` |

## 검증

- `npm run typecheck`, `npm run lint`, `npm run build` 통과.
- `npm test` 단위 테스트 24개 통과. URL 정규화, 비공개 주소 차단, HTTP 성공 코드, 만료 기간, 상태 전이를 검사한다.
- `npm run test:integration` MySQL API 통합 시나리오 2개 통과. 동시 FREE 한도, 모니터 자동 생성, 조직 간 격리, 토큰 재사용 폐기, Socket.IO 인증과 조직 Room 격리, 300초 예약, 장애·복구·통계 및 Discord 모의 발송·429 처리·발송 이력을 검사한다.
- `npm audit --omit=dev --audit-level=high` 실행 결과 운영 의존성 취약점 0건. 전체 개발 도구 감사에는 별도 취약점이 남아 있다.
- Node 22 Docker에서 API, Caddy, 새 MySQL 볼륨의 마이그레이션, WebSocket 연결 및 API 재시작 뒤 도메인 유지 확인.
- 직접 검사 및 별도 DB 관제에서 `example.com`의 자동 HTTP 200, TLS 인증서, DNS 결과 및 RDAP 만료일의 저장을 확인했다. HTTP 표본으로 API 가동률을 확인했다.
- Chromium Playwright E2E 1개 통과. 가입, 재로그인, 도메인 등록과 상세, 장애 이력, Discord 채널 및 테스트 예약, 새로고침 후 세션 유지를 확인했다.

## 확인한 오류

- 초기 MySQL 마이그레이션에서 외래 키와 저장 생성 열의 조합이 거부됐다. 활성 장애 인덱스를 가상 열을 사용하는 복합 고유 인덱스로 변경했고, 실패 중 생성된 테이블을 유지한 채 마이그레이션을 완료했다.
- 도메인 목록 SQL의 예약어 별칭을 교체했다. 반복 테스트가 가입 제한에 걸려 통합 테스트 요청의 클라이언트 주소를 실행별로 격리했다.
- npm이 Nest의 HTTP 및 Socket.IO 어댑터를 API workspace 아래에 설치한 경우 런타임 자동 탐색이 실패했다. API 실행 스크립트와 컨테이너에 workspace 모듈 경로를 설정했다.

## 남은 검증과 다음 작업

- 사용자의 실제 Discord Webhook 연결과 장애·복구 알림 수신은 배포 환경에서 확인한다. 통합 테스트에서는 모의 Discord 응답으로 발송 경로를 검증했다.
- 운영 GitHub Actions 실행과 배포는 원격 변경 시 별도로 확인한다.
- 여러 API 인스턴스 간 실시간 브로드캐스트, 도메인 소유권 검증 및 PRO 과금은 이후 범위다. 외부 Discord에서 요청 수락 여부가 불확실할 때는 재시도로 중복 메시지가 발생할 수 있다. [구현 구조](ARCHITECTURE.md)

## 회원가입 후속 변경

- 개발 환경의 브라우저 동일 출처 인증 요청을 허용해 자동 로그인 403을 수정했다. 운영 환경은 지정한 `WEB_ORIGIN`을 검사한다.
- 가입 시 비밀번호 확인과 전화번호를 받는다. `UserContact1795071600002` 마이그레이션은 기존 계정의 전화번호를 NULL로 두고 모든 계정에 `is_verified` 기본값 true를 적용한다.
- 타입 검사, 린트, 빌드, 단위 및 MySQL 통합 테스트를 통과했다. 설정된 Origin과 다른 테스트 포트에서 Chromium 가입, 자동 로그인 및 재로그인을 확인했다.

## 대시보드 정확성 및 운영 화면

- 기존 요약은 모든 모니터에 `UP`을 요구했다. 예를 들어 HTTP·SSL·DNS가 `UP`이고 RDAP가 `UNKNOWN`이면 정상 수가 0이었다. 현재 요약과 도메인 목록은 같은 HTTP 상태 SQL을 사용한다. `UNIQUE(domain_id,type)`가 도메인별 HTTP 모니터를 하나로 제한한다. HTTP가 없는 도메인은 `UNKNOWN`, 비활성 HTTP는 `PAUSED`다. `UP`과 `DOWN`을 제외한 모든 상태는 기타에 포함한다. SSL, DNS, RDAP의 개별 상태는 진단 열 및 상세 화면에 표시한다.
- 평균 HTTP 응답과 신규 서비스 장애 KPI는 최근 24시간의 성공 HTTP 검사 및 HTTP Incident를 기준으로 한다. 도메인별 24시간 가동률은 SUCCESS ÷ (SUCCESS + FAILURE)다. UNKNOWN과 관제 중지·관측 공백은 분모에 포함하지 않는다. 성공·실패 표본이 없으면 가동률은 NULL이다.
- HTTP 이력은 도메인 권한 검증 후 최근 1시간·24시간·7일의 실제 표본을 반환한다. 실패와 미확인 응답시간은 NULL이다. 24시간 타임라인은 HTTP 상태 전이 이벤트를 사용하며 두 검사 간격을 초과한 구간은 데이터 없음으로 표시한다. PAUSED는 다음 전이까지 유지하고, 장애·복구 확인 구간에서 해당 Incident를 연결한다. TLS 만료 위험도는 최신 인증서의 만료 일시를 조회 시점과 비교한다.
- 도메인 목록은 ID 커서와 페이지당 50개 제한을 사용한다. 이력은 모니터 한 개와 7일 범위, 최대 12,000개 표본으로 제한한다. 상태 전이에는 `monitor_status_history` 복합 인덱스를 추가했다. 데이터는 UTC로 저장하고 브라우저에서 사용자 로컬 시간으로 표기한다.
- 대시보드는 실시간 연결 상태를 서비스 상태와 별도로 표시한다. Socket.IO가 재연결되면 데이터를 다시 읽고, 연결과 무관하게 REST로 15초마다 갱신한다.
- MySQL 테스트에서 HTTP/RDAP 불일치, 상태 합계, 조직 격리, 실패 표본, 기간 범위, 인증서 만료를 검증했다. Chromium에서는 빈 화면과 API 오류 복구, 기존 가입·로그인·도메인 등록·Discord 설정, 그래프 및 타임라인, 모바일 너비, 실시간 재연결을 검증했다. 브라우저 그래프 데이터는 테스트 응답을 사용했으며, 실제 표본의 응답 계약은 MySQL 테스트에서 확인했다.
