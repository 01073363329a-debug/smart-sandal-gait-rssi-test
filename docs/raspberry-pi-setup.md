# Raspberry Pi 설치

Raspberry Pi OS 64-bit, Python 3.11 이상을 기준으로 한다.

## 1. 프로젝트 복사

USB 또는 `scp`로 이 저장소를 Pi에 복사한다. 권장 위치는 홈 디렉터리이다.

```bash
cd ~
# 예: USB에서 복사했다면
# cp -a /media/pi/USB/smart-sandal-gait-rssi-test ~/smart-sandal-gait-rssi-test
cd ~/smart-sandal-gait-rssi-test
```

## 2. 설치 스크립트

```bash
chmod +x scripts/install-pi.sh scripts/run-pi.sh
./scripts/install-pi.sh
```

스크립트는 다음을 수행한다.

* `python3-venv`, `bluez` 설치
* `.venv` 생성 및 `gait-rssi` 패키지 설치
* `/etc/gait-rssi-collector.env` 생성
* 설치를 실행한 일반 사용자명으로 systemd 유닛 생성
* 해당 사용자를 `bluetooth` 그룹에 추가

## 3. 환경변수

```bash
sudo nano /etc/gait-rssi-collector.env
```

최소한 다음을 실제 값으로 바꾼다.

```bash
RECEIVER_TOKEN=노트북서버와-동일한-토큰
WS_SERVER_URL=ws://WINDOWS_LAN_IP:8080/ws/receiver
RECEIVER_ID=rpi5-gait-test-01
LEFT_BEACON_MAC=C3:00:00:3F:3B:7E
RIGHT_BEACON_MAC=C3:00:00:3F:3B:90
```

IP 주소는 소스코드가 아니라 이 파일에만 적는다. 노트북 IP 확인 방법은 `docs/windows-setup.md`를 본다.

## 4. Bluetooth 확인

```bash
bluetoothctl --version
rfkill unblock bluetooth
sudo systemctl status bluetooth
bluetoothctl show
```

`Powered: yes` 인지 확인한다.

## 5. 수동 실행

```bash
cd ~/smart-sandal-gait-rssi-test
source .venv/bin/activate
export PYTHONPATH="$PWD/raspberry_pi/src"
python -m gait_rssi
```

또는:

```bash
./scripts/run-pi.sh
```

설치 후 `bluetooth` 그룹 권한이 반영되도록 한 번 로그아웃했다가 다시 로그인하거나 재부팅한다.

## 6. systemd

```bash
sudo systemctl enable gait-rssi-collector
sudo systemctl start gait-rssi-collector
sudo systemctl status gait-rssi-collector
journalctl -u gait-rssi-collector -f
```

중지:

```bash
sudo systemctl stop gait-rssi-collector
```

## 7. 사용자 권한

설치 스크립트는 실행한 일반 사용자를 `bluetooth` 그룹에 자동으로 추가한다. 다음 명령으로 실제 값을 확인한다.

```bash
systemctl cat gait-rssi-collector | grep -E '^(User|Group)='
id
```

서비스 파일 원본의 `__GAIT_RSSI_USER__`, `__GAIT_RSSI_GROUP__`는 설치 시 치환되는 자리표시자이다. 서비스가 `root` 또는 존재하지 않는 `pi` 사용자로 실행되어서는 안 된다.

## 8. 시뮬레이터

BLE 비컨이 없을 때:

```bash
python raspberry_pi/simulators/gait_simulator.py --simulate --pattern gait
```
