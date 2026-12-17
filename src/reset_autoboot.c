/*
 * SPDX-License-Identifier: MIT
 *
 * Re-enters the UF2/DFU bootloader automatically after ZMK_SETTINGS_RESET_ON_START
 * completes, eliminating the need for a second manual double-tap reset during
 * installer-driven resets.
 */

#include <zephyr/init.h>
#include <zephyr/kernel.h>
#include <zephyr/sys/reboot.h>

#if IS_ENABLED(CONFIG_RETENTION_BOOT_MODE)
#include <zephyr/retention/bootmode.h>
#endif

#if IS_ENABLED(CONFIG_SOC_SERIES_NRF52X)
#include <hal/nrf_power.h>
#endif

#define ADAFRUIT_DFU_MAGIC_UF2_RESET 0x57

static bool is_usb_vbus_present(void) {
#if IS_ENABLED(CONFIG_SOC_SERIES_NRF52X)
    return nrf_power_usbregstatus_vbusdet_get(NRF_POWER);
#else
    return true;
#endif
}

static void reset_autoboot_work_handler(struct k_work *work) {
    ARG_UNUSED(work);

    /* Only auto-enter bootloader while plugged into USB so battery-powered
     * devices do not drain power sitting in bootloader mode. */
    if (!is_usb_vbus_present()) {
        return;
    }

#if IS_ENABLED(CONFIG_RETENTION_BOOT_MODE)
    bootmode_set(BOOT_MODE_TYPE_BOOTLOADER);
#elif IS_ENABLED(CONFIG_SOC_SERIES_NRF52X)
    nrf_power_gpregret_set(NRF_POWER, 0, ADAFRUIT_DFU_MAGIC_UF2_RESET);
#endif

    sys_reboot(SYS_REBOOT_COLD);
}

static K_WORK_DELAYABLE_DEFINE(reset_autoboot_work, reset_autoboot_work_handler);

static int zmk_web_installer_reset_autoboot_init(void) {
    k_work_schedule(&reset_autoboot_work,
                    K_MSEC(CONFIG_ZMK_WEB_INSTALLER_RESET_AUTOBOOT_DELAY_MS));
    return 0;
}

/* Run after CONFIG_ZMK_SETTINGS_RESET_ON_START_INIT_PRIORITY (default 60). */
SYS_INIT(zmk_web_installer_reset_autoboot_init, APPLICATION, 95);
