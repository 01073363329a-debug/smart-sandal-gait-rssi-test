# 실제 장비 검증 체크리스트

이 문서는 코드·시뮬레이터 테스트로 확정할 수 없는 항목을 Raspberry Pi 5와 실제 양발 비컨으로 확인하는 절차이다. 각 결과는 `확인`, `실패`, `확실하지 않음` 중 하나로 기록한다.

## 1. BlueZ 반복 광고와 실제 광고주기

터미널 A:

```bash
sudo btmon | tee btmon-precheck.log
```

터미널 B:

```bash
source .venv/bin/activate
export PYTHONPATH="$PWD/raspberry_pi/src"
python -m gait_rssi
```

60초 동안 두 MAC의 `LE Advertising Report` 수와 collector 로그·사전점검 `packet_count`를 비교한다. `btmon`에는 반복 패킷이 많지만 Bleak callback이 현저히 적으면 BlueZ D-Bus 또는 컨트롤러 중복 필터를 추가 조사한다. 코드의 `DuplicateData=True`만으로 HCI 단계까지 검증됐다고 판단하지 않는다.

## 2. 양발 동시 수집과 500 ms 무수신 비율

두 비컨을 같은 거리와 높이에 놓고 60초 사전점검을 3회 수행한다. 양발 각각 다음 값을 기록한다.

- `packet_count`
- `packets_per_sec`
- `estimated_advertising_interval_ms`
- `missing_window_ratio`
- `verdict`

500 ms 무수신 비율 10% 미만은 실제 광고주기가 이를 지원할 때만 목표로 사용한다. 한쪽만 나쁘면 비컨 배터리·부착 방향·가림을 바꿔 재시험한다.

## 3. systemd와 Bluetooth 권한

```bash
systemctl cat gait-rssi-collector | grep -E '^(User|Group|WorkingDirectory|ExecStart)='
id
systemctl status bluetooth --no-pager
sudo systemctl restart gait-rssi-collector
systemctl status gait-rssi-collector --no-pager
journalctl -u gait-rssi-collector -n 100 --no-pager
```

기대 결과는 서비스 사용자가 설치를 실행한 일반 사용자이고, 해당 사용자가 `bluetooth` 그룹에 포함되며, 서비스가 재부팅 후 자동 실행되는 것이다. `User=pi` 고정, `User=root`, Bluetooth 권한 오류가 보이면 설치 스크립트를 다시 실행하고 재로그인한다.

## 4. Wi-Fi·서버 연결 중단과 pending 재전송

1. 시험 세션을 시작하고 10초 수집한다.
2. Windows 서버를 20초 종료하거나 Pi의 Wi-Fi를 끊는다.
3. Pi의 pending 깊이와 파일 크기가 증가하는지 확인한다.
4. 연결을 복구한다.
5. pending 깊이가 ACK에 따라 감소하는지 확인한다.
6. 서버 JSONL에서 sequence 중복·누락 여부를 확인한다.

```bash
du -h data/pending/pending.jsonl
tail -n 100 data/collector.log
```

서버 복구 후 JSONL에는 각 sequence가 한 번씩만 있어야 한다. `batch_not_stored`가 있으면 pending 파일을 삭제하지 않는다.

## 5. Raspberry Pi 재시작 sequence

sequence 1 이상이 저장된 활성 세션에서 Pi 수집기만 재시작한다. 재연결 후 서버 `start_session.next_sequence`와 Pi pending 최대값보다 큰 sequence로 새 데이터가 이어지는지 JSONL에서 확인한다. sequence가 1로 돌아가면 시험을 중단한다.

## 6. 실제 보행·영상 시각 비교

`docs/run-test.md`의 A~E 단계를 수행하고 영상 파일명과 서버 생성 세션 ID를 함께 기록한다. raw 그래프의 x축은 `received_at_utc`, 집계선은 `window_ended_at_utc`를 사용한다. 영상의 카운트다운·알림음 시각과 RSSI 변화를 비교하되, 의료적 정확도나 걸음 수 확정으로 해석하지 않는다.

## 7. 한 수신기로 양발 구분 가능성

왼발 단독·오른발 단독 동작을 각각 3세트 수행한다. 반대쪽 발을 고정했을 때 움직인 발의 RSSI 변화가 반복적으로 더 크게 나타나는지 확인한다. 환경과 거리별 결과가 일관되지 않으면 `확실하지 않음`으로 기록하고 수신기 위치를 달리해 반복한다.
