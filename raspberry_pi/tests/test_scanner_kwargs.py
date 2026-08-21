from gait_rssi.scanner import bleak_scanner_kwargs


def test_linux_scanner_kwargs_use_documented_duplicate_data(monkeypatch):
    monkeypatch.setattr("gait_rssi.scanner.sys.platform", "linux")
    kwargs = bleak_scanner_kwargs("hci0")
    assert kwargs["scanning_mode"] == "active"
    assert kwargs["bluez"]["adapter"] == "hci0"
    assert kwargs["bluez"]["filters"]["DuplicateData"] is False
    assert kwargs["bluez"]["filters"]["Transport"] == "le"


def test_non_linux_does_not_pass_bluez(monkeypatch):
    monkeypatch.setattr("gait_rssi.scanner.sys.platform", "win32")
    kwargs = bleak_scanner_kwargs("hci0")
    assert "bluez" not in kwargs
