/*
 * SPDX-License-Identifier: MIT
 *
 * Event-driven 1200-baud touch listener on the active USB CDC ACM UART.
 * Zero periodic polling (zero battery impact when unplugged) and completely
 * out-of-band so ZMK Studio RPC byte traffic on the same port is untouched.
 */

#include <zephyr/device.h>
#include <zephyr/drivers/uart/cdc_acm.h>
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
#define BOOTLOADER_TOUCH_BAUD 1200U
#define REBOOT_DELAY_MS 150

#if DT_HAS_CHOSEN(zmk_web_installer_uart)
#define TRIGGER_UART_NODE DT_CHOSEN(zmk_web_installer_uart)
#elif DT_HAS_CHOSEN(zmk_studio_rpc_uart)
#define TRIGGER_UART_NODE DT_CHOSEN(zmk_studio_rpc_uart)
#elif DT_HAS_CHOSEN(zephyr_console)
#define TRIGGER_UART_NODE DT_CHOSEN(zephyr_console)
#elif DT_NODE_EXISTS(DT_NODELABEL(cdc_acm_uart0))
#define TRIGGER_UART_NODE DT_NODELABEL(cdc_acm_uart0)
#endif

#ifdef TRIGGER_UART_NODE

static void enter_bootloader_work_handler(struct k_work *work) {
    ARG_UNUSED(work);

#if IS_ENABLED(CONFIG_RETENTION_BOOT_MODE)
    bootmode_set(BOOT_MODE_TYPE_BOOTLOADER);
#elif IS_ENABLED(CONFIG_SOC_SERIES_NRF52X)
    nrf_power_gpregret_set(NRF_POWER, 0, ADAFRUIT_DFU_MAGIC_UF2_RESET);
#endif
    sys_reboot(SYS_REBOOT_COLD);
}

static K_WORK_DELAYABLE_DEFINE(enter_bootloader_work, enter_bootloader_work_handler);

static void on_dte_rate_changed(const struct device *dev, uint32_t rate) {
    ARG_UNUSED(dev);
    if (rate == BOOTLOADER_TOUCH_BAUD) {
        k_work_reschedule(&enter_bootloader_work, K_MSEC(REBOOT_DELAY_MS));
    }
}

static int zmk_web_installer_cdc_trigger_init(void) {
    const struct device *dev = DEVICE_DT_GET(TRIGGER_UART_NODE);
    if (!device_is_ready(dev)) {
        return -ENODEV;
    }
    return cdc_acm_dte_rate_callback_set(dev, on_dte_rate_changed);
}

SYS_INIT(zmk_web_installer_cdc_trigger_init, APPLICATION, 95);

#endif /* TRIGGER_UART_NODE */
