/**
 * Nordic nRF5 SDK / adafruit-nrfutil CRC-16 (CRC-16/CCITT-FALSE).
 * Matches nordicsemi/dfu/crc16.py and nRF5 SDK crc16_compute().
 */
export function calcCrc16(data: Uint8Array, init = 0xffff): number {
  let crc = init & 0xffff;
  for (let i = 0; i < data.length; i++) {
    crc = ((crc >> 8) & 0x00ff) | ((crc << 8) & 0xff00);
    crc ^= data[i];
    crc ^= (crc & 0x00ff) >> 4;
    crc ^= (crc << 12) & 0xffff;
    crc ^= ((crc & 0x00ff) << 5) & 0xffff;
  }
  return crc & 0xffff;
}
