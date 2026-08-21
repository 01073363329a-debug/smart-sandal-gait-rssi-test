# 설정

`default.json`은 MAC 매핑과 주기 기본값만 담는다. 노트북 IP, 토큰, 비밀번호는 넣지 않는다.

실행 시 우선순위:

1. 환경변수 / `.env`
2. `config/default.json`
3. 코드 기본값

데이터 보호 기본값:

* pending 최대 크기: 256 MiB
* 새 시험 시작에 필요한 최소 디스크 여유: 512 MiB
* WebSocket 단일 메시지 최대 크기: 1 MiB
* WebSocket heartbeat 확인 간격: 15초

필요한 경우 `.env`의 `PENDING_MAX_BYTES`, `MIN_FREE_DISK_BYTES`, `WS_MAX_PAYLOAD_BYTES`, `WS_HEARTBEAT_INTERVAL_MS`로 변경한다. 보호값을 낮추거나 비활성화하기 전에 실제 시험 데이터 크기를 측정한다.
