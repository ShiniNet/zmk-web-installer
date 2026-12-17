/*
 * SPDX-License-Identifier: MIT
 *
 * Static firmware metadata marker kept in .rodata for installer inspection.
 * Anchored via SYS_INIT so --gc-sections never strips the static library object.
 */

#include <zephyr/init.h>
#include <zephyr/toolchain.h>

static const char zmk_web_installer_meta_str[] =
    "ZMK_WEB_INSTALLER_META:"
    "kb=" CONFIG_ZMK_WEB_INSTALLER_KEYBOARD_ID ";"
    "side=" CONFIG_ZMK_WEB_INSTALLER_SIDE ";"
    "role=" CONFIG_ZMK_WEB_INSTALLER_ROLE ";"
    "ver=" CONFIG_ZMK_WEB_INSTALLER_VERSION ";";

const char *zmk_web_installer_get_meta(void) {
    return zmk_web_installer_meta_str;
}

static const char *volatile zmk_web_installer_meta_anchor;

static int zmk_web_installer_meta_init(void) {
    zmk_web_installer_meta_anchor = zmk_web_installer_meta_str;
    return 0;
}

SYS_INIT(zmk_web_installer_meta_init, APPLICATION, 99);
