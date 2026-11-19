# Docker 배포 설정

개발 Compose의 app 프로필은 API, 마이그레이션, Caddy 웹 프록시 및 MySQL을 실행한다. 운영 환경에서는 아래 값을 별도의 환경 파일에서 관리하고, Node 컨테이너의 API 포트는 프록시 네트워크 안에 둔다.

| 환경 변수 | 운영 설정 |
|---|---|
| `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `MYSQL_ROOT_PASSWORD` | 전용 DB와 자격 증명 |
| `JWT_SECRET` | 32자 이상인 지속적인 임의 시크릿 |
| `WEBHOOK_KEY` | Base64 인코딩한 지속적인 32바이트 암호화 키 |
| `OBSERA_NODE_ENV` | `production` |
| `OBSERA_WEB_ORIGIN` | 브라우저 주소의 HTTPS Origin |
| `OBSERA_SITE_ADDRESS` | Caddy 리스너 주소 |
| `OBSERA_BIND`, `OBSERA_HTTP_PORT`, `OBSERA_CONTAINER_HTTP_PORT` | 호스트와 컨테이너 간 HTTP 포트 매핑 |

기본 Compose는 loopback HTTP 바인딩을 제공한다. TLS를 관리하는 상위 프록시가 있으면 브라우저의 HTTPS Origin을 설정하고 `/api/*` 및 `/socket.io/*`를 같은 Caddy 서비스로 전달한다. Caddy가 직접 공개 TLS를 처리하는 구성에서는 서버에 맞게 80/443 매핑과 인증서 데이터 볼륨을 별도로 구성한다.

MySQL 서버의 시간대는 UTC로 설정한다. 마이그레이션은 API가 사용하기 전에 한 번 적용한다. 기존 DB에서 업데이트할 때는 마이그레이션 전 백업을 확보한다. 여러 검사 워커는 같은 MySQL을 사용하며, API 인스턴스 간 Socket.IO 전달에는 공유 어댑터가 필요하다. 현재 기본 배포는 API 한 인스턴스를 사용하며 REST 폴링으로 최신 상태를 보완한다.
