# Obsera

개인 프로젝트에서 상용 SaaS로 확장할 통합 서비스 관제 프로젝트입니다.

## Codespaces 빠른 시작

1. `chore/codespaces-starter` 브랜치에서 Codespace를 생성합니다.
2. 자동 설치가 끝나면 터미널에서 `npm run dev`를 실행합니다.
3. Ports 탭에서 5173(Vue)와 3000(NestJS)을 확인합니다.

초기 생성이 실패하면 `bash scripts/bootstrap.sh`를 실행하세요.

## 구성

- `apps/api`: NestJS + TypeORM 의존성 (자동 생성)
- `apps/web`: Vue 3 + Vite + TypeScript (자동 생성)
- `docker-compose.yml`: MySQL 8 개발 DB

**현재는 개발환경 뼈대만 준비된 상태입니다.** 인증, Entity, 관제 기능은 다음 단계에서 구현합니다. Codespaces 포트는 Private으로 유지하고 개발용 DB 비밀번호를 운영 환경에 사용하지 마세요.
