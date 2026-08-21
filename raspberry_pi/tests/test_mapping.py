from gait_rssi.mapping import BeaconMapping, normalize_mac


def test_normalize_mac_colon_and_plain():
    assert normalize_mac("c3:00:00:3f:3b:7e") == "C3:00:00:3F:3B:7E"
    assert normalize_mac("C300003F3B7E") == "C3:00:00:3F:3B:7E"


def test_mapping_filters_unknown_mac():
    mapping = BeaconMapping("C3:00:00:3F:3B:7E", "C3:00:00:3F:3B:90")
    assert mapping.foot_for("C3:00:00:3F:3B:7E") == "left"
    assert mapping.foot_for("C3:00:00:3F:3B:90") == "right"
    assert mapping.foot_for("AA:BB:CC:DD:EE:FF") is None
