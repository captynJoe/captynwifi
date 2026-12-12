# CAPTYN WiFi router hardening -- MikroTik L009 (RouterOS 7)
#
# Audit 2026-12-12 (read-only, from the WiFi server):
#   - RouterOS 7.20.8 has unauthenticated holes fixed in long-term 7.23.8+:
#     CVE-2026-84411 (web admin, code execution), CVE-2026-67281 (WebFig file
#     read), CVE-2026-67276/86060/67279 (SSH login bypass, exploited since
#     2 Sep 2026), CVE-2026-67277 (bandwidth-test server).
#   - Paying customers could reach telnet, FTP, the web admin page, Winbox and
#     API-SSL: the hotspot LAN (bridge) is in the LAN list and services listened
#     on every address. MAC-Winbox, MAC-telnet and neighbour discovery ran on
#     the LAN too. admin could log in from any address.
#   - Hotspot bypasses match on MAC only, so copying an AP's MAC gives free
#     internet. "BYG" (FA:D4:C1:95:45:9D, a random MAC) is bypassed.
#   - No signs of compromise: users admin + codex-inspect (read-only, SSH key)
#     only, no scripts/scheduler/tunnels/rogue DNS.
#
# Run each step in a Winbox/SSH terminal with Safe Mode on (Ctrl+X): if the
# session drops, the router undoes the step. Nothing here touches the hotspot
# (ports 64872-64875), RADIUS, PPPoE, the fair queue or the Omada forward.

# --- 0. backup first --------------------------------------------------------
/system backup save name=pre-hardening-20261212
/export file=pre-hardening-20261212

# --- 1. close management services customers could reach ----------------------
/ip service set telnet disabled=yes
/ip service set ftp disabled=yes
/ip service set www disabled=yes
/ip service set www-ssl disabled=yes
/ip service set api-ssl disabled=yes
# The WiFi server (10.8.0.6) and the admin VPN host (10.8.0.2) only.
/ip service set [find name=api] address=10.8.0.6/32,10.8.0.2/32
# Winbox from Joe's PC (Omada controller) and the VPN only.
/ip service set winbox address=192.168.88.90/32,10.8.0.0/24
/ip service set ssh address=10.8.0.2/32,10.8.0.6/32

# Layer-2 management and discovery off on the customer LAN.
/tool mac-server set allowed-interface-list=none
/tool mac-server mac-winbox set allowed-interface-list=none
/tool mac-server ping set enabled=no
/ip neighbor discovery-settings set discover-interface-list=none
/tool bandwidth-server set enabled=no

/ip ssh set strong-crypto=yes
/ip settings set tcp-syncookies=yes

# admin only from the VPN and Joe's PC. Check you can still log in from
# where you manage the router BEFORE leaving Safe Mode.
/user set [find name=admin] address=10.8.0.0/24,192.168.88.90/32

# Firewall: the API rule allowed the whole VPN /24; the server is 10.8.0.6.
/ip firewall filter set [find comment="CAPTYN governor API"] src-address=10.8.0.6
# Defence in depth: customers never reach router management ports, whatever
# a future service setting says. (Hotspot logins are NAT-redirected to
# 64873-64875 before this chain, so they're unaffected.)
/ip firewall filter add chain=input in-interface=bridge src-address=!192.168.88.90 protocol=tcp \
    dst-port=21,22,23,80,443,2000,8291,8728,8729 action=drop \
    comment="CAPTYN: customers can't reach router management" \
    place-before=[find comment="defconf: drop all not coming from LAN"]

# --- 2. upgrade RouterOS (off-peak: ~3 min offline for everyone) --------------
# Long-term 7.23.8 or later fixes the CVEs above. Settings carry over.
/system package update set channel=long-term
/system package update check-for-updates
:put [/system package update get latest-version]
# Only if that prints 7.23.8 or later:
/system package update install
# After it comes back, match the RouterBOARD firmware and reboot once more:
/system routerboard upgrade
/system reboot

# --- 3. free-internet hole: pin bypassed devices to their IP ------------------
# "BYG" is a random MAC with free internet. Remove unless you know it:
/ip hotspot ip-binding remove [find comment="BYG"]
# Each bypassed AP/PC gets a static DHCP lease and its binding is tied to that
# IP, so a copied MAC alone no longer bypasses the hotspot. Devices that are
# offline (no lease, e.g. E5-F6) are skipped; rerun when they're back.
:foreach b in=[/ip hotspot ip-binding find type=bypassed] do={
  :local m [/ip hotspot ip-binding get $b mac-address]
  :local l [/ip dhcp-server lease find mac-address=$m]
  :if ([:len $l] > 0) do={
    /ip dhcp-server lease make-static $l
    /ip hotspot ip-binding set $b address=[/ip dhcp-server lease get $l address]
  }
}

# --- 4. check --------------------------------------------------------------
# /ip service print
# /ip firewall filter print where comment~"CAPTYN"
# /ip hotspot ip-binding print
# /system resource print   (version)

# --- roll back ---------------------------------------------------------------
# /system backup load name=pre-hardening-20261212   (restores everything)
