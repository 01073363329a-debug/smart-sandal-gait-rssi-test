# 문제 해결

## Raspberry Pi가 서버에 붙지 않음

* 노트북과 Pi가 같은 LAN인지 확인한다.
* 서버가 `0.0.0.0:8080`에서 듣고 있는지 확인한다.
* Windows 방화벽 인바운드 8080 규칙을 확인한다.
* `WS_SERVER_URL`이 `ws://IP:8080/ws/receiver` 형태인지 확인한다. `wss://`나 잘못된 경로를 쓰지 않는다.
* `RECEIVER_TOKEN`이 서버 `.env`와 Pi env 파일에서 같은지 확인한다.
* 서버 로그에서 `auth_failed`가 보이면 토큰 또는 `receiver_id` 문제다.

## 브라우저만 연결되고 Pi는 끊김

Pi 역할은 `/ws/receiver`, 브라우저는 `/ws/browser`이다. 경로를 바꾸지 않는다.

## 비컨이 안 보임

```bash
bluetoothctl
scan on
```

대상 MAC `C3:00:00:3F:3B:7E`, `C3:00:00:3F:3B:90`이 광고되는지 확인한다.

```bash
sudo btmon
```

광고 패킷이 커널/BlueZ 단에 반복 수신되는지 본다. 여기 없으면 Bleak 문제가 아니라 라디오/비컨/거리 문제다.

```bash
hciconfig -a
# 또는
bluetoothctl show
```

어댑터가 `UP RUNNING`, `Powered: yes`인지 확인한다.

버전:

```bash
bluetoothctl --version
python -c "import bleak; print(bleak.__version__)"
```

## 반복 광고가 1회만 콜백됨

Linux 커널/BlueZ는 광고 중복을 억제할 수 있다. 이 프로젝트는 문서화된 Bleak 옵션만 사용한다.

* 활성 스캔 (`scanning_mode="active"`)
* BlueZ `DuplicateData: true` (반복 광고 보고를 위해 광고 데이터 중복 검출 비활성)

이 설정은 HCI `LE Set Scan Enable`의 `Filter Duplicates`를 바꾸지 않는다. 커널이 HCI 단에서 중복을 버리면 콜백이 줄어든다.

확인 순서와 대체 수집 방법은 `docs/ble-repeat-advertisement.md`를 본다.

## 사전점검이 부적합

* 추정 광고 간격이 500 ms보다 길면 500 ms 창에 빈 구간이 생기는 것이 정상일 수 있다. 성공으로 처리하지 말고 `caution`/`unsuitable`을 기록한다.
* 비컨 배터리, 거리(1~1.5 m), 높이(30~50 cm), 몸통 가림을 조정한다.
* USB Bluetooth 동글은 1차 시험에서 사용하지 않는다.

## CSV가 비어 있음

실시간 그래프는 세션 시작 전에도 보일 수 있다. JSONL/CSV는 `시험 세션 시작` 이후, 그리고 Pi가 받은 `session_id`와 일치하는 배치만 저장한다. 세션을 먼저 시작하고 몇 초 기다린 뒤 종료한다.

## 시간 차이 경고

노트북과 Pi의 시계를 맞춘다. Raspberry Pi:

```bash
timedatectl status
sudo timedatectl set-ntp true
```

Windows는 인터넷 시간 동기화를 켠다. 경고 임계값 기본값은 2000 ms이다.

## 미전송 데이터가 남음

Pi의 `PENDING_QUEUE_PATH`(기본 `data/pending/pending.jsonl`)를 본다. 재접속 후 ACK를 받아야 제거된다. 프로세스가 죽어도 JSONL append + compact로 복구한다.

ACK는 서버 JSONL에 batch가 `fsync`되었거나, 서버 재시작 복구 과정에서 같은 sequence가 실제 JSONL에 존재하는 것이 확인된 경우에만 전송된다. `batch_not_stored`가 표시되면 pending 파일을 삭제하지 말고 서버의 `SESSION_DIR`, 디스크 여유 공간과 파일 권한을 확인한다.

`derived_csv_error`가 표시되면 원본 JSONL은 저장됐지만 windows 또는 raw CSV 작성에 실패한 것이다. 시스템은 세션을 자동 종료한다. 해당 JSONL을 보존하고 디스크 여유·파일 권한을 해결한 뒤 새 세션으로 다시 시험한다.

기본 보호값은 pending 최대 256 MiB, 최소 디스크 여유 512 MiB이다. `pending_storage_blocked`가 표시되면 새 시험을 시작하지 말고 다음을 확인한다.

```bash
df -h
du -h data/pending/pending.jsonl
tail -n 50 data/collector.log
```

## 원격 브라우저에서 버튼이 비활성화됨

다른 장치에서 연 대시보드는 읽기 전용이다. 시험 시작·종료·사전점검·화면 초기화는 Windows 서버가 실행되는 같은 노트북의 `http://127.0.0.1:8080/`에서만 수행한다.
