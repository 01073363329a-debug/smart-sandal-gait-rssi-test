# 양발 BLE 비컨 RSSI 보행 시험 시스템

Raspberry Pi 5에서 왼발·오른발 BLE 비컨의 RSSI를 연속 수집하고, Windows 노트북 서버로 WebSocket 전송한 뒤 브라우저에서 500 ms 단위로 관찰하는 **기술 검증용** 시험 시스템이다.

의료적 판단, 걸음 수 확정, 낙상 판정, 임상 해석을 위한 제품이 아니다. 기존 스마트샌들 시스템과 저장소·프로세스·데이터가 분리되어 있다.

## 시스템 목적

* 발 움직임이 BLE RSSI 변화로 보이는지 확인
* 왼발과 오른발 신호를 구분해 볼 수 있는지 확인
* 500 ms 집계와 수신 품질(무수신, 재접속, sequence)을 기록
* 스마트폰 영상과 RSSI 변화 시점을 사후 비교

## 아키텍처

```
양발 BLE 비컨 2개
        │ 광고 패킷 (원본 주기)
        ▼
Raspberry Pi 5 (내장 Bluetooth, 연속 스캔)
  bleak 콜백 → 원시 샘플 → 500ms 집계 → pending JSONL
        │ WebSocket /ws/receiver  (RECEIVER_TOKEN)
        ▼
Windows 노트북 Node.js 서버
  스키마·MAC·토큰 검증, ACK, 세션 JSONL/CSV
        │ WebSocket /ws/browser
        ▼
같은 노트북 브라우저 대시보드 (Chart.js 로컬 파일)
```

BLE 스캔은 서버 연결이 끊겨도 계속된다. 미전송 세션 배치는 Pi의 pending JSONL에 남고, 재접속 후 sequence 순서로 다시 보낸다. 서버 JSONL에 영구 저장된 것이 확인된 ACK 항목만 제거한다. 서버 재시작 시 활성 세션과 실제 저장 sequence를 JSONL에서 복구한다.

## 디렉터리 구조

```
smart-sandal-gait-rssi-test/
  raspberry_pi/     BLE 수집기, 집계, WS 클라이언트, systemd, 테스트
  server/           Express + ws, 세션 저장, 브라우저 UI
  shared/schema/    공통 JSON Schema
  config/           기본 매핑과 주기
  scripts/          설치·실행·시험 스크립트
  docs/             설치, 시험 절차, 진단
  data/             런타임 전용, Git 제외
```

## 요구 장비

* Raspberry Pi 5 1대 (내장 Bluetooth, USB 동글 없음)
* BLE 비컨 2개
  * 왼발 `C3:00:00:3F:3B:7E`
  * 오른발 `C3:00:00:3F:3B:90`
* Windows 노트북 1대
* 스마트폰 1대 (촬영 전용, 업로드 없음)

메인 화면에는 MAC 대신 `왼발`/`오른발`을 표시한다.

## Windows 서버 설치

PowerShell:

```powershell
cd C:\Users\user-pc\Desktop\보폭실증연구\smart-sandal-gait-rssi-test
Copy-Item .env.example .env
notepad .env
cd server
npm install
```

`.env`에서 `RECEIVER_TOKEN`을 긴 임의 값으로 바꾼다. 실제 비밀번호를 코드에 넣지 않는다.

## Raspberry Pi 설치

Bash:

```bash
cd ~/smart-sandal-gait-rssi-test
chmod +x scripts/install-pi.sh scripts/run-pi.sh
./scripts/install-pi.sh
sudo nano /etc/gait-rssi-collector.env
```

자세한 내용은 `docs/raspberry-pi-setup.md`.

## 서버 실행

PowerShell:

```powershell
cd C:\Users\user-pc\Desktop\보폭실증연구\smart-sandal-gait-rssi-test
.\scripts\run-server.ps1
```

또는:

```powershell
cd C:\Users\user-pc\Desktop\보폭실증연구\smart-sandal-gait-rssi-test\server
node src\index.js
```

## Pi 프로그램 실행

Bash:

```bash
cd ~/smart-sandal-gait-rssi-test
./scripts/run-pi.sh
```

또는 venv:

```bash
source .venv/bin/activate
export PYTHONPATH="$PWD/raspberry_pi/src"
python -m gait_rssi
```

## 브라우저 접속 주소

* 서버 노트북: `http://127.0.0.1:8080/`
* 같은 PC 다른 표기: `http://localhost:8080/`
* 다른 장치: `http://<WINDOWS_LAN_IP>:8080/`

다른 장치에서 접속한 대시보드는 읽기 전용이다. 시험 시작·종료·사전점검은 서버 노트북의 `127.0.0.1` 또는 `localhost` 화면에서만 실행한다.

## Windows 방화벽

관리자 PowerShell:

```powershell
New-NetFirewallRule -DisplayName "Gait RSSI Server 8080" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow
```

## 서버 IP 확인

PowerShell:

```powershell
Get-NetIPAddress -AddressFamily IPv4 | Select-Object IPAddress, InterfaceAlias
```

`WS_SERVER_URL` 예: `ws://192.168.0.10:8080/ws/receiver`  
IP는 `.env`에만 넣고 소스에 고정하지 않는다.

## 환경변수

| 이름 | 용도 | 기본 |
| --- | --- | --- |
| `LEFT_BEACON_MAC` | 왼발 | `C3:00:00:3F:3B:7E` |
| `RIGHT_BEACON_MAC` | 오른발 | `C3:00:00:3F:3B:90` |
| `RECEIVER_ID` | Pi 식별 | `rpi5-gait-test-01` |
| `WINDOW_MS` | 집계 주기 | `500` |
| `PRECHECK_SECONDS` | 사전점검 | `60` |
| `WS_SERVER_URL` | Pi → 서버 | `ws://YOUR_WINDOWS_LAN_IP:8080/ws/receiver` |
| `SERVER_PORT` | HTTP/WS 포트 | `8080` |
| `PENDING_QUEUE_PATH` | 미전송 큐 | `./data/pending/pending.jsonl` |
| `PENDING_MAX_BYTES` | pending 최대 크기 | `268435456` (256 MiB) |
| `MIN_FREE_DISK_BYTES` | 새 시험에 필요한 최소 여유 | `536870912` (512 MiB) |
| `WS_MAX_PAYLOAD_BYTES` | WebSocket 메시지 최대 크기 | `1048576` |
| `WS_HEARTBEAT_INTERVAL_MS` | 끊긴 연결 확인 간격 | `15000` |
| `LOG_LEVEL` | 로그 | `INFO` |
| `RECEIVER_TOKEN` | 인증 | `.env`만 사용 |

## 사전점검

대시보드의 `60초 사전점검` 또는 Pi가 `start_precheck` control을 수신하면 60초 정지 신호를 모아 패킷 수, 초당 수신, 간격 통계, RSSI 평균/중앙값/표준편차/MAD, 500 ms 무수신 비율, 추정 광고 간격을 계산한다. 무수신 비율의 분모는 첫·마지막 수신 구간이 아니라 설정된 전체 60초의 120개 window이다. 광고 주기가 500 ms보다 길거나 누락이 크면 `caution` 또는 `unsuitable`이다.

## 실제 시험

`docs/run-test.md`의 단계 A~E를 따른다. 세션 시작 전 메타데이터를 입력하고, 3초 카운트다운과 알림음을 영상에 넣는다.

## 시뮬레이터

개발 PC에 BLE가 없을 때:

```powershell
cd C:\Users\user-pc\Desktop\보폭실증연구\smart-sandal-gait-rssi-test
$env:RECEIVER_TOKEN = "replace-with-a-long-random-token"
$env:PYTHONPATH = "$PWD\raspberry_pi\src"
python raspberry_pi\simulators\gait_simulator.py --simulate --pattern gait
```

패턴: `static`, `left_only`, `right_only`, `gait`, `missing`

## 테스트

PowerShell:

```powershell
cd C:\Users\user-pc\Desktop\보폭실증연구\smart-sandal-gait-rssi-test
pip install -r raspberry_pi\requirements-dev.txt
cd raspberry_pi
$env:PYTHONPATH = "$PWD\src"
python -m pytest -q
cd ..\server
npm install
npm test
cd ..
python scripts\integration_test.py
```

Bash:

```bash
./scripts/run-tests.sh
```

## systemd

```bash
sudo systemctl enable gait-rssi-collector
sudo systemctl start gait-rssi-collector
sudo systemctl stop gait-rssi-collector
journalctl -u gait-rssi-collector -f
```

## 수집 데이터 위치

* 서버 세션: `data/sessions/<session_id>/`
* Pi 미전송 큐: `data/pending/pending.jsonl`
* Pi 로그: `data/collector.log`

CSV 컬럼은 `docs/data-spec.md`를 본다.

## 알려진 제한사항

* Linux/BlueZ는 HCI 단에서 광고 중복을 억제할 수 있다. 자세한 진단은 `docs/ble-repeat-advertisement.md`.
* 비컨 제품명, 실제 광고 주기, 송신 세기는 코드에 가정하지 않는다. 사전점검이 추정값을 보여 준다.
* 1차 버전은 DB, Prisma, Docker를 쓰지 않는다.
* 개발 PC에서 mock/시뮬레이터 통과는 실제 Raspberry Pi + 비컨 시험을 대체하지 않는다.
* RSSI는 환경 간섭에 민감하다. 탐색 기준일 뿐 임상 지표가 아니다.

## 문서

* `docs/windows-setup.md`
* `docs/raspberry-pi-setup.md`
* `docs/run-test.md`
* `docs/troubleshooting.md`
* `docs/data-spec.md`
* `docs/ble-repeat-advertisement.md`
* `docs/hardware-validation.md`
