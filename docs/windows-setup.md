# Windows 노트북 서버 설치

Node.js LTS(20 이상)가 필요하다. 이 프로젝트는 1차 버전에서 Docker와 데이터베이스를 사용하지 않는다.

## 1. Node.js 확인

PowerShell:

```powershell
node -v
npm -v
```

## 2. 의존성 설치

```powershell
cd C:\path\to\smart-sandal-gait-rssi-test\server
npm install
```

## 3. 환경변수

저장소 루트에서:

```powershell
cd C:\path\to\smart-sandal-gait-rssi-test
Copy-Item .env.example .env
notepad .env
```

`RECEIVER_TOKEN`을 긴 임의 문자열로 바꾼다. Raspberry Pi의 `/etc/gait-rssi-collector.env`와 값이 같아야 한다.

## 4. 서버 실행

```powershell
cd C:\path\to\smart-sandal-gait-rssi-test
.\scripts\run-server.ps1
```

또는:

```powershell
cd C:\path\to\smart-sandal-gait-rssi-test\server
$env:RECEIVER_TOKEN = "replace-with-a-long-random-token"
node src\index.js
```

기본 주소:

* 대시보드: `http://127.0.0.1:8080/`
* 같은 노트북 브라우저: `http://localhost:8080/`
* 다른 장치: `http://WINDOWS_LAN_IP:8080/`

같은 노트북의 loopback 화면만 시험 시작·종료·사전점검 명령을 보낼 수 있다. 다른 장치에서 연 화면은 실시간 확인과 진단을 위한 읽기 전용이다.

## 5. 서버 LAN IP 확인

```powershell
Get-NetIPAddress -AddressFamily IPv4 | Select-Object IPAddress, InterfaceAlias
```

또는:

```powershell
ipconfig
```

`192.168.` 또는 `10.` 로 시작하는 무선/유선 어댑터 주소를 Raspberry Pi `WS_SERVER_URL`에 넣는다.

## 6. Windows 방화벽

Raspberry Pi가 접속하려면 인바운드 TCP 8080을 허용해야 한다.

관리자 PowerShell:

```powershell
New-NetFirewallRule -DisplayName "Gait RSSI Server 8080" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow
```

규칙 확인:

```powershell
Get-NetFirewallRule -DisplayName "Gait RSSI Server 8080"
```

사설 네트워크 프로필인지 확인한다. 공용 네트워크로 잡혀 있으면 같은 Wi-Fi라도 차단될 수 있다.

## 7. 오프라인 화면

Chart.js는 `server/public/vendor/chart.umd.min.js`에 포함되어 있다. 시험 중 인터넷이 없어도 대시보드가 동작해야 한다.
