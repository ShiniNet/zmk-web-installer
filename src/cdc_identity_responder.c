/*
 * SPDX-License-Identifier: MIT
 *
 * Interrupt-driven identity responder on the dedicated zmk,web-installer-uart
 * CDC ACM interface (typically split peripherals without ZMK Studio RPC).
 *
 * Host sends:   "ZMK_META?\n"
 * Device replies: "ZMK_WEB_INSTALLER_META:kb=...;side=...;role=...;ver=...;id=<hex>;\n"
 *
 * Uses pure RX interrupts with zero timers/polling (zero battery impact).
 */

#include <stdio.h>
#include <string.h>
#include <zephyr/device.h>
#include <zephyr/drivers/uart.h>
#include <zephyr/init.h>
#include <zephyr/kernel.h>

#if IS_ENABLED(CONFIG_HWINFO)
#include <zephyr/drivers/hwinfo.h>
#endif

extern const char *zmk_web_installer_get_meta(void);

#if DT_HAS_CHOSEN(zmk_web_installer_uart)
#define IDENTITY_UART_NODE DT_CHOSEN(zmk_web_installer_uart)

static char rx_line[32];
static size_t rx_len;

static void write_str(const struct device *dev, const char *s) {
    while (*s != '\0') {
        uart_poll_out(dev, (unsigned char)*s++);
    }
}

static void identity_reply_work_handler(struct k_work *work) {
    ARG_UNUSED(work);
    const struct device *dev = DEVICE_DT_GET(IDENTITY_UART_NODE);
    if (!device_is_ready(dev)) {
        return;
    }

    write_str(dev, zmk_web_installer_get_meta());

#if IS_ENABLED(CONFIG_HWINFO)
    uint8_t dev_id[8];
    ssize_t id_len = hwinfo_get_device_id(dev_id, sizeof(dev_id));
    if (id_len > 0) {
        char id_buf[24];
        size_t pos = 0;
        pos += (size_t)snprintf(id_buf + pos, sizeof(id_buf) - pos, "id=");
        for (ssize_t i = 0; i < id_len && pos + 2 < sizeof(id_buf); i++) {
            pos += (size_t)snprintf(id_buf + pos, sizeof(id_buf) - pos, "%02x", dev_id[i]);
        }
        if (pos + 1 < sizeof(id_buf)) {
            id_buf[pos++] = ';';
            id_buf[pos] = '\0';
        }
        write_str(dev, id_buf);
    }
#endif

    write_str(dev, "\n");
}

static K_WORK_DEFINE(identity_reply_work, identity_reply_work_handler);

static void identity_uart_isr(const struct device *dev, void *user_data) {
    ARG_UNUSED(user_data);

    while (uart_irq_update(dev) && uart_irq_is_pending(dev)) {
        if (!uart_irq_rx_ready(dev)) {
            continue;
        }
        uint8_t buf[16];
        int n = uart_fifo_read(dev, buf, sizeof(buf));
        for (int i = 0; i < n; i++) {
            char c = (char)buf[i];
            if (c == '\n' || c == '\r') {
                if (rx_len == 9 && memcmp(rx_line, "ZMK_META?", 9) == 0) {
                    k_work_submit(&identity_reply_work);
                }
                rx_len = 0;
            } else if (rx_len < sizeof(rx_line) - 1) {
                rx_line[rx_len++] = c;
            } else {
                rx_len = 0;
            }
        }
    }
}

static int zmk_web_installer_identity_init(void) {
    const struct device *dev = DEVICE_DT_GET(IDENTITY_UART_NODE);
    if (!device_is_ready(dev)) {
        return -ENODEV;
    }
    uart_irq_callback_user_data_set(dev, identity_uart_isr, NULL);
    uart_irq_rx_enable(dev);
    return 0;
}

SYS_INIT(zmk_web_installer_identity_init, APPLICATION, 96);

#endif /* DT_HAS_CHOSEN(zmk_web_installer_uart) */
