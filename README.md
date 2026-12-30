# Obsera

도메인 하나로 HTTP 가용성과 응답시간, TLS 인증서, DNS 레코드, 등록 만료일을 관제합니다. HTTP 실패 3회 연속이면 장애를 기록하고 성공 2회 연속이면 복구를 기록합니다. Discord Webhook을 연결하면 장애·복구 및 만료 예정 알림을 받을 수 있습니다.

## 화면 미리보기

> 아래 화면은 개발 중인 Obsera MVP의 실행 화면입니다. 수치와 기능은 개발 진행에 따라 달라질 수 있습니다.

### 대시보드

![Obsera 대시보드](docs/screenshots/dashboard.png)

등록 도메인 수, 정상·장애 현황, 평균 HTTP 응답시간, 최근 24시간 장애 수를 한눈에 확인할 수 있습니다. 도메인별 상태 목록, 응답시간 추이, 가동률 타임라인, SSL 만료 예정 및 최근 상태 변경도 제공합니다.

### 도메인 관리

![Obsera 도메인 관리](docs/screenshots/domains.png)

도메인을 등록해 HTTP 가용성, 응답시간, SSL, DNS 및 도메인 만료 정보를 관제합니다. FREE 요금제의 도메인 등록 한도는 조직당 3개입니다.

스크린샷은 예시 도메인으로 등록 목록을 보여줍니다. 이름이 길면 말줄임표로 표시되며, 마우스를 올리면 전체 이름을 확인할 수 있습니다.

### 장애 이력

![Obsera 장애 이력](docs/screenshots/incidents.png)

검사 결과를 기반으로 생성된 장애 기록을 확인하는 화면입니다. 스크린샷은 장애가 발생하지 않아 빈 목록이 표시된 상태입니다.

### Discord 알림 설정

![Obsera 알림 설정](docs/screenshots/notifications.png)

Discord Webhook 채널을 등록하고 장애·복구 알림을 관리하는 화면입니다. 실제 알림 전달 여부는 별도 테스트가 필요합니다.

### 계정 설정

![Obsera 계정 설정](docs/screenshots/account.png)

로그인 계정, 현재 요금제, 도메인 사용량을 확인하고 비밀번호를 변경할 수 있습니다.

## 아키텍처

```mermaid
flowchart LR
    User[사용자 브라우저] -->|Vue 3 SPA| Web[웹 앱]
    Web -->|REST API / Socket.IO| API[NestJS API]
    API --> DB[(MySQL)]
    API -->|HTTP · TLS · DNS · 만료일 검사| Target[등록 도메인]
    API -->|장애·복구·만료 알림| Discord[Discord Webhook]
```

- 검사 엔진이 등록 도메인의 HTTP 가용성·응답시간, TLS 인증서, DNS 레코드, 등록 만료일을 주기적으로 확인합니다.
- 상태 변경은 Socket.IO로 대시보드에 실시간 반영됩니다.

## 설계 결정

- **장애 판정에 히스테리시스 적용**: HTTP 실패 3회 연속이면 장애로 기록하고 성공 2회 연속이면 복구로 기록합니다. 일시적인 네트워크 흔들림이 곧바로 장애 알림으로 이어지는 것을 막기 위해서입니다.
- **Webhook URL 암호화 저장**: Discord Webhook URL은 `WEBHOOK_KEY`로 암호화해 저장합니다. 같은 DB를 쓰는 인스턴스는 같은 키를 써야 합니다.
- **요금제 한도를 서버에서 강제**: FREE 요금제는 조직당 도메인 3개, Discord 채널 1개, HTTP 검사 주기 5분으로 제한합니다.

## Codespaces 및 로컬 개발

Node.js 22와 Docker Compose가 필요합니다.

```bash
cp -n .env.example .env
docker compose up -d --wait mysql
npm install
npm run dev
```

5173번 포트의 Vue 앱에 접속해 가입하고 도메인을 등록하세요. NestJS는 3000번 포트에서 실행되며 Vite가 API와 Socket.IO 요청을 프록시합니다. 개발용 Swagger UI는 `/api/docs`, API 준비 상태는 `/api/v1/health/ready`입니다. Codespaces에서는 5173번 HTTPS 포워딩 주소로 접속하세요. 개발 환경은 브라우저의 동일 출처 인증 요청을 허용하고 HTTPS 요청에는 Secure 쿠키를 사용합니다. 운영 환경의 허용 주소는 `WEB_ORIGIN`으로 설정합니다.

도메인 URL에 경로, 쿼리 또는 프래그먼트가 있으면 루트 경로만 등록됩니다. 스킴을 생략하면 HTTPS를 사용합니다. `www`와 루트 도메인은 별개입니다. FREE 요금제는 조직당 도메인 3개, Discord 채널 1개 및 HTTP 5분 검사 주기를 제공합니다.

Discord 채널을 저장하기 전에 `openssl rand -base64 32`로 생성한 값으로 `WEBHOOK_KEY`를 설정하세요. 이 키는 Webhook URL의 암호화와 복호화에 사용되므로 동일한 DB를 사용하는 인스턴스는 같은 키를 사용해야 합니다.

## Docker로 전체 실행

```bash
docker compose --profile app up -d --build
```

기본 브라우저 주소는 `http://localhost:8080`입니다. Compose가 DB 준비 상태를 기다린 다음 마이그레이션을 실행합니다. MySQL 데이터는 `mysql_data` 볼륨에 저장됩니다. 운영 설정은 [배포 문서](docs/DEPLOYMENT.md)를 참고하세요.

## 검증 명령

```bash
npm run typecheck
npm run lint
npm test
npm run db:migrate
npm run test:integration
npx playwright install --with-deps chromium
npm run test:browser
npm run build
npm audit --omit=dev --audit-level=high
```

통합 테스트에는 마이그레이션을 적용한 전용 MySQL 테스트 DB를 사용하세요. 검사 엔진과 Discord 발송은 테스트에서 모의 처리합니다. [구현 상태와 후속 작업](docs/IMPLEMENTATION_PROGRESS.md)을 참고하세요.
