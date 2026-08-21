# BLE 반복 광고 진단

요구사항은 비컨 광고를 가능한 한 원본 주기로 수집하는 것이다. 500 ms는 집계·전송·화면 주기이지 스캔 start/stop 주기가 아니다.

## 이 프로젝트가 사용하는 Bleak API

공식 `BleakScanner` 인자만 사용한다. 추측성 옵션은 넣지 않는다.

Linux/BlueZ:

* `scanning_mode="active"`
* `bluez={"filters": {"Transport": "le", "DuplicateData": True}}`
* 선택: `bluez={"adapter": "hci0"}`

[BlueZ Adapter API](https://bluez.readthedocs.io/en/latest/adapter-api/)에서 `DuplicateData=true`는 광고 데이터 중복 검출을 비활성화하여 반복 광고 보고를 허용하는 필터이다. Bleak에는 이 값을 `bluez.filters.DuplicateData`로 전달한다. 다만 이 설정만으로 HCI `LE Set Scan Enable`의 `Filter Duplicates` 동작까지 보장하지 않는다. Linux 커널이나 컨트롤러가 광고를 미리 합치면 callback 횟수가 실제 패킷 수보다 적을 수 있으므로 반드시 `btmon`과 비교한다.

## bluetoothctl

```bash
bluetoothctl --version
bluetoothctl show
bluetoothctl scan on
```

대상 MAC이 반복적으로 갱신되는지 관찰한다. RSSI가 바뀌지 않으면 컨트롤러/스택이 중복을 억제하는 신호일 수 있다.

## btmon

```bash
sudo btmon
```

`LE Advertising Report`가 같은 주소에 대해 광고 주기만큼 찍히는지 본다.

* `btmon`에는 반복 패킷이 있는데 Bleak 콜백이 거의 없으면 Bleak/BlueZ D-Bus 쪽을 의심한다.
* `btmon`에도 거의 없으면 비컨 광고 주기, 거리, 간섭, 어댑터 상태를 의심한다.

## 어댑터 상태

```bash
systemctl status bluetooth
hciconfig -a
rfkill list
```

`DOWN`, `Powered: no`, soft/hard block이면 수집 전에 복구한다.

## 버전 확인

```bash
bluetoothctl -v
python3 -c "import bleak, sys; print('python', sys.version); print('bleak', bleak.__version__)"
```

사전점검 결과의 `estimated_advertising_interval_ms`와 `packets_per_sec`를 함께 기록한다.

## 대체 수집 방법

반복 광고가 시험에 필요할 정도로 전달되지 않고, `btmon`에서는 패킷이 보일 때:

1. 동일 내장 어댑터로 `btmon` 로그를 일정 시간 저장해 RSSI 시계열을 사후 추출한다. 실시간 WebSocket 경로와 별도 검증용이다.
2. BlueZ를 최신 Raspberry Pi OS 패키지로 올린 뒤 같은 시험을 반복한다.
3. 1차 시험 범위 밖이지만, 이후 단계에서 별도 USB 동글 + 다른 스캔 백엔드를 비교 시험할 수 있다. 현재 코드는 내장 Bluetooth만 전제한다.
4. HCI raw dump(`btmon --write`)는 권한과 로그 용량이 크므로 진단 시에만 사용한다.

어떤 경우에도 500 ms마다 스캔을 껐다 켜는 방식으로 대체하지 않는다.
