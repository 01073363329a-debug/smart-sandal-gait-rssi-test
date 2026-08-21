# 데이터 규격

스키마 파일: `shared/schema/websocket-messages.schema.json`

`schema_version`은 `1.0.0`이다.

## WebSocket 경로

| 역할 | 경로 | 인증 |
| --- | --- | --- |
| Raspberry Pi / 시뮬레이터 | `/ws/receiver` | hello 메시지의 `RECEIVER_TOKEN` |
| 브라우저 | `/ws/browser` | 1차 버전 없음(로컬 LAN) |

## Pi → 서버 메시지

* `hello` — 연결 직후 1회
* `batch` — 500 ms 집계 + 해당 창의 모든 원시 샘플
* `heartbeat` — 기본 5초
* `precheck_result` — 60초 사전점검 결과
* `status` — 선택적 상태

`batch`는 창 안에서 가장 강한 RSSI 하나만 남기지 않는다. 수신된 광고를 모두 `samples`에 넣는다. 샘플이 없으면 `aggregate.missing=true`이고 RSSI 필드는 `null`이다. 이전 값을 복사하지 않는다.

## 서버 → Pi

* `ack` — `session_id + sequence`. 중복 배치에도 ACK를 보내 클라이언트가 대기열을 비우게 한다.
* `control` — `start_session`, `stop_session`, `start_precheck`, `pong`

## 저장 파일

세션 디렉터리: `data/sessions/<session_id>/`

| 파일 | 내용 |
| --- | --- |
| `<id>.jsonl` | 원본 batch JSON 한 줄씩 |
| `<id>-windows.csv` | 500 ms 집계, 발마다 한 행 |
| `<id>-raw.csv` | 원시 광고 샘플 |
| `<id>-meta.json` | 시험 메타데이터 |

영상 파일은 저장하지 않는다. 영상 파일명만 메타데이터에 남긴다.

## windows CSV 컬럼

`session_id, sequence, window_id, window_started_at_utc, window_ended_at_utc, sent_at_utc, server_received_at_utc, receiver_id, foot, display_name, beacon_mac, sample_count, latest_rssi, min_rssi, max_rssi, mean_rssi, median_rssi, rssi_range, missing`

## raw CSV 컬럼

`session_id, sequence, window_id, foot, display_name, beacon_mac, rssi, received_at_utc, monotonic_ms`

## 예비 판정에 쓰는 값

정지 구간 `rssi_mad`와 `max(3, 3 × MAD)` 임계값은 사후 CSV 분석용이다. 실시간 화면이 임상 판정을 내리지 않는다.
