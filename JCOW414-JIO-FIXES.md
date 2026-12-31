# JCOW414 OpenWrt — Jio GPON working-image changes

**Base:** [UdayKhare09/jcow414-openwrt](https://github.com/UdayKhare09/jcow414-openwrt)
`v1.0.1-rc1` (commit `cada7dc`, "airoha: gpon: add Nokia/ALCL OLT support without
regressing Radisys").

**Device:** Sercomm JioFiber **JCOW414** — Airoha **EN7528** SoC + **EN7571** laser
(rev 2), on a Jio **Nokia / ALCL** OLT line (VLAN 1015 IPoE).

This image is the `v1.0.1-rc1` base with four connectivity fixes and one UI
addition on top. Everything below is baked into the image so a clean flash comes
up with working IPv4 + IPv6 internet out of the box.

**Shareable:** nothing device-specific is hardcoded. The GPON serial and the pon0
MAC are both derived from each unit's own factory data, so the same image works on
any JioFiber JCOW414.

---

## 1. GPON O5 stability — GPIO21 BOSA TX VCC  *(the root-cause fix)*

**Symptom:** the ONU reached O5 but the OLT sent `Deactivate_ONU-ID` ~6 s after
`Assign_Alloc-ID`, over and over (a slow, unstable "deactivate loop"): no usable
upstream, no DHCP, no internet.

**Cause:** on the JCOW414, **GPIO21** is the BOSA **TX VCC** switch (stock
`led.conf` maps it as LED102; GPIO21 **LOW = TX supply on**, HIGH = off). OpenWrt
left GPIO21 floating, so the first *data* T-CONT upstream bursts after O5 were
optically malformed, the EN7571 **rogue-transmitter latch** tripped, and the OLT
deactivated the ONU.

**Fix (credit: UdayKhare09 [PR #21](https://github.com/UdayKhare09/jcow414-openwrt/pull/21)):**
drive GPIO21 through the xPON PHY's optional `vcc-disable` line — the driver holds
it low while powered and high when off, matching stock R2.61 behaviour at O5.

**File:** `target/linux/airoha/dts/en7528_jiofiber.dtsi`, in `&xpon_phy`:
```dts
&xpon_phy {
	status = "okay";
	/* GPIO21 = BOSA TX VCC (low = on). Without this GPIO21 floats, the first
	 * data T-CONT bursts after O5 are malformed, the EN7571 rogue latch trips,
	 * and the OLT sends Deactivate_ONU-ID ~6 s after Assign_Alloc-ID. */
	vcc-disable-gpios = <&pinctrl 21 GPIO_ACTIVE_HIGH>;
};
```

The PHY driver (patch `930-340` / `phy-airoha-xpon.c`) consumes this via
`devm_gpiod_get_optional(dev, "vcc-disable", GPIOD_OUT_HIGH)` and
`gpiod_set_value_cansleep(priv->vcc_disable_gpio, !enable)`.

**Result:** O5 holds rock-solid — 0 deactivates over an hour of sampling
(`ubus call xpon.agent omci_status` state stays O5, `onu_id` locked).

---

## 2. DHCPv4 — the pon0 MAC "+1" bug  *(the second root-cause fix)*

**Symptom:** with O5 stable the WAN still got **no DHCP lease** on a clean flash.

**Cause:** the Jio BNG keys the IPoE session off the GPON serial **and** the pon0
upstream **source MAC**, which must be the unit's **label MAC** (`...:88`). But the
base DTS gives `&gdm2` (pon0) `nvmem-cells = <&macaddr_bl 1>` — the `1` is an
**offset that adds +1 to the last byte** of the factory MAC, so pon0 comes up as
`...:89`. O5 still reaches (the serial is derived separately and stays correct),
but the BNG withholds the lease because the source MAC no longer matches the
registered subscriber. Verified: `:89` → no lease; `:88` → immediate lease.

**Fix** — `target/linux/airoha/dts/en7528_jiofiber.dtsi`, `&gdm2`:
```dts
/* pon0 must use the base factory MAC (offset 0 = the label MAC). Offset 1
 * adds +1 (...:88 -> ...:89) and the BNG then rejects the lease. */
nvmem-cells = <&macaddr_bl 0>;   /* was <&macaddr_bl 1> */
```

This is **device-independent**: every unit reads its own factory MAC from nvmem and
comes up with its own correct label MAC — **nothing is hardcoded**. No DHCP option
60/61 is needed (plain `proto dhcp` works once the MAC is right).

**Result:** WAN DHCPv4 lease obtained (e.g. `10.211.81.42/21`, 3600 s), default
route installed, `ping 8.8.8.8` 0 % loss.

---

## 3. DNS — resolver fallback  *(lease carries no DNS)*

**Symptom:** after the lease, names didn't resolve even though `ping 8.8.8.8`
worked.

**Causes:** (a) the Jio DHCP lease arrives with an **empty** DNS-server option, so
dnsmasq had no upstream; (b) the base image ships **https-dns-proxy** (DoH), which
wants to resolve its own endpoint over DNS before DNS works — a bootstrap
deadlock.

**Fix** — `files/etc/uci-defaults/99-custom-setup`:
```sh
uci -q delete dhcp.@dnsmasq[0].doh_server
uci -q delete dhcp.@dnsmasq[0].doh_backup_server
uci -q delete dhcp.@dnsmasq[0].noresolv
uci add_list dhcp.@dnsmasq[0].server='49.45.0.3'   # Jio resolver
uci add_list dhcp.@dnsmasq[0].server='8.8.8.8'     # public fallback
/etc/init.d/https-dns-proxy disable 2>/dev/null
```

**Result:** DNS resolves; full IPv4 internet.

---

## 4. IPv6 — request a /64 so LAN clients get a public address

**Symptom:** WAN had IPv6 (GUA + default route), but LAN clients got no IPv6.

**Cause:** Jio delegates only a **/64** prefix via DHCPv6-PD. OpenWrt's LAN
default `ip6assign=60` asks to carve a /60 out of that, which mismatches, so
odhcpd stops advertising the prefix to the LAN.

**Fix** — `files/etc/uci-defaults/99-custom-setup`:
```sh
uci set network.lan.ip6assign='64'
```
(The base already sets `wan6` to `dhcpv6` with `reqaddress=try` / `reqprefix=auto`,
and `dhcp.lan` to `ra=server` / `dhcpv6=server`.)

**Result:** LAN clients get a full public GUA from the `/64`
(e.g. `2405:201:402f:a063::/64`) via SLAAC/DHCPv6.

> **Known limitation (client-side, not the router):** a LAN host that does its own
> IP *forwarding* (e.g. a PC running Docker/libvirt) has `accept_ra=0` by default
> and will ignore the router's RA. On such a host set
> `sysctl net.ipv6.conf.<iface>.accept_ra=2`. Normal clients need nothing.

---

## 5. "Reboot / Boot Bank" — LuCI page (single reboot entry)

Adds **System → Reboot / Boot Bank** with two buttons:
- **Reboot** — normal `/sbin/reboot`.
- **Reboot to Jio Stock** — flips the boot bank to the stock firmware, then
  reboots. Replaces the unreliable manual boot-bank command.

The stock LuCI **"Reboot"** menu entry is **removed** so there is only one reboot
item (our page already has a plain Reboot button). It is deleted at first boot by
`95-hide-reboot-menu`, which drops just the `admin/system/reboot` key from
`luci-mod-system.json` (version-independent; all other System entries untouched).

**Files (shipped via the tree's `files/` overlay):**
| File | Purpose |
|------|---------|
| `files/usr/libexec/jioboot-to-stock` | runs `en75_chboot factory`, syncs, reboots |
| `files/www/luci-static/resources/view/jioboot/boot.js` | the LuCI view (two buttons) |
| `files/usr/share/luci/menu.d/luci-app-jioboot.json` | menu entry `admin/system/jioboot` |
| `files/usr/share/rpcd/acl.d/luci-app-jioboot.json` | rpcd ACLs for the exec calls |
| `files/etc/uci-defaults/95-hide-reboot-menu` | removes the stock "Reboot" menu entry |

The bank switch uses the target's `/sbin/en75_chboot factory` (→ stock / OS-B);
`en75_chboot openwrt` returns to OpenWrt (OS-A).

---

## 6. GPON serial — derived from the MAC (nothing hardcoded)

**Important:** the xPON driver's *built-in* default serial is **wrong**
(e.g. `SCOM16B52A9E`). The Jio OLT reaches O5 with any serial but only
**provisions** (OMCI + GEM datapath) the *registered* serial — so with the wrong
serial you get O5 but `OMCI=0`, no datapath, `pon0.1015` stays NO-CARRIER, and
there is **no DHCP lease**. The serial must therefore be set to the real one.

The real serial is **`SCOM` + the last 4 bytes of the unit's own pon0 MAC**
(MAC `...:4C:A6:29:88` → `SCOM4CA62988`). The first-boot script derives and sets it
from each unit's own hardware MAC, so **nothing is hardcoded** and every unit gets
its own correct serial:
```sh
pon_mac=$(cat /sys/class/net/pon0/address)
sn="SCOM$(echo "$pon_mac" | cut -d: -f3-6 | tr -d ':' | tr 'a-f' 'A-F')"
uci set xpon.main.serial="$sn"
```
This runs in `uci-defaults` (before rpcd / the xpon agent), so the agent registers
with the correct serial on first boot. `jiofiber-config native` does the same
derivation for a manual re-apply; `jiofiber-config clone <SN> <MAC>` clones another
subscriber for testing.

> The derivation depends on the pon0 MAC being the real label MAC — which is
> exactly what the §2 `macaddr_bl 0` fix guarantees.

---

## Build

```sh
cp jcow414.defconfig .config && make defconfig
make -j"$(nproc)"
```
Output sysupgrade image: `bin/targets/airoha/en7528/openwrt-*-jcow414-*-sysupgrade.bin`.

**Flashing (safety):** sysupgrade only. **Never** write `mtd0` (bootloader),
`mtd1` (romfile), or the stock recovery bank — keep those intact so
"Reboot to Jio Stock" always has a stock image to return to.
