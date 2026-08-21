# 데이터 규격

스키마 파일: `shared/schema/websocket-messages.schema.json`

`schema_version`은 `1.0.0`이다.

## WebSocket 경로

| 역할 | 경로 | 인증 |
| --- | --- | --- |
| Raspberry Pi / 시뮬레이터 | `/ws/receiver` | hello 메시지의 `RECEIVER_TOKEN` |
| 브라우저 | `/ws/browser` | 원격은 읽기 전용, 시험 제어는 서버 노트북 loopback만 허용 |

## Pi → 서버 메시지

* `hello` — 연결 직후 1회
* `batch` — 500 ms 집계 + 해당 창의 모든 원시 샘플
* `heartbeat` — 기본 5초
* `precheck_result` — 60초 사전점검 결과
* `status` — 선택적 상태

`batch`는 창 안에서 가장 강한 RSSI 하나만 남기지 않는다. 수신된 광고를 모두 `samples`에 넣는다. 샘플이 없으면 `aggregate.missing=true`이고 RSSI 필드는 `null`이다. 이전 값을 복사하지 않는다.

## 서버 → Pi

* `ack` — `session_id + sequence`. JSONL에 영구 저장된 새 batch 또는 JSONL에서 확인된 중복 batch에만 보낸다.
* `control` — `start_session`, `stop_session`, `start_precheck`, `pong`

`start_session`에는 서버가 생성한 `session_id`와 `next_sequence`가 포함된다. Pi는 `max(next_sequence - 1, 같은 세션의 pending 최대 sequence)` 뒤에서 새 sequence를 만든다. 이전 버전 서버처럼 `next_sequence`가 없는 제어 메시지는 안전한 연속성을 확인할 수 없으므로 세션 시작을 거부한다.

세션 ID는 브라우저 입력을 사용하지 않고 서버가 생성한다. 서버는 세션 경로를 `SESSION_DIR` 내부로 다시 검증한다.

## 저장 파일

세션 디렉터리: `data/sessions/<session_id>/`

| 파일 | 내용 |
| --- | --- |
| `<id>.jsonl` | 원본 batch JSON 한 줄씩 |
| `<id>-windows.csv` | 500 ms 집계, 발마다 한 행 |
| `<id>-raw.csv` | 원시 광고 샘플 |
| `<id>-meta.json` | 시험 메타데이터 |

영상 파일은 저장하지 않는다. 영상 파일명만 메타데이터에 남긴다.

JSONL이 원시 데이터의 기준 파일이다. 서버는 JSONL append와 `fsync` 성공 후에만 sequence를 저장 완료로 간주한다. 서버 재시작 시 meta와 JSONL을 읽어 활성 세션 및 실제 저장 sequence를 복구한다. JSONL 저장 뒤 파생 CSV 작성이 실패하면 원본 batch에는 ACK하되 세션을 즉시 오류 종료하여 불완전한 CSV 상태로 시험을 계속하지 않는다.

raw sample에 개별 `received_at_utc`가 있으므로 대시보드 raw 점은 이 수집 시각을 사용한다. 500 ms 집계선은 `window_ended_at_utc`를 사용하며 브라우저 도착 시각을 사용하지 않는다.

## windows CSV 컬럼

`session_id, sequence, window_id, window_started_at_utc, window_ended_at_utc, sent_at_utc, server_received_at_utc, receiver_id, foot, display_name, beacon_mac, sample_count, latest_rssi, min_rssi, max_rssi, mean_rssi, median_rssi, rssi_range, missing`

## raw CSV 컬럼

`session_id, sequence, window_id, foot, display_name, beacon_mac, rssi, received_at_utc, monotonic_ms`

## 예비 판정에 쓰는 값

정지 구간 `rssi_mad`와 `max(3, 3 × MAD)` 임계값은 사후 CSV 분석용이다. 실시간 화면이 임상 판정을 내리지 않는다.
