// The ordinary parts of a circuit board: a short name for the model, and KiCad's symbol and footprint for the tool. Every pair is
// checked with KiCad itself in infra/board/tests/test_board.py. Everything else comes from the parts library with its real pins
// (docs/PARTS_LIBRARY.md).

/** [symbol, footprint, what it is and what its pins are] */
export type Ordinary = [symbol: string, footprint: string, say: string];

export const ORDINARY: Record<string, Ordinary> = {
  R0402: ['Device:R', 'Resistor_SMD:R_0402_1005Metric', 'resistor, 1/16 W'],
  R0603: ['Device:R', 'Resistor_SMD:R_0603_1608Metric', 'resistor, 1/10 W'],
  R0805: ['Device:R', 'Resistor_SMD:R_0805_2012Metric', 'resistor, 1/8 W'],
  R1206: ['Device:R', 'Resistor_SMD:R_1206_3216Metric', 'resistor, 1/4 W'],
  R2512: ['Device:R', 'Resistor_SMD:R_2512_6332Metric', 'resistor, 1 W'],
  C0402: ['Device:C', 'Capacitor_SMD:C_0402_1005Metric', 'ceramic capacitor up to 1 uF'],
  C0603: ['Device:C', 'Capacitor_SMD:C_0603_1608Metric', 'ceramic capacitor up to 10 uF'],
  C0805: ['Device:C', 'Capacitor_SMD:C_0805_2012Metric', 'ceramic capacitor up to 22 uF'],
  C1206: ['Device:C', 'Capacitor_SMD:C_1206_3216Metric', 'ceramic capacitor up to 47 uF'],
  C1210: ['Device:C', 'Capacitor_SMD:C_1210_3225Metric', 'ceramic capacitor up to 100 uF, or 10 uF 50 V'],
  CP_5MM: ['Device:C_Polarized', 'Capacitor_SMD:CP_Elec_5x5.4', 'electrolytic capacitor 5 mm; 1 is +'],
  CP_6MM: ['Device:C_Polarized', 'Capacitor_SMD:CP_Elec_6.3x7.7', 'electrolytic capacitor 6.3 mm; 1 is +'],
  CP_8MM: ['Device:C_Polarized', 'Capacitor_SMD:CP_Elec_8x10.5', 'electrolytic capacitor 8 mm; 1 is +'],
  CP_10MM: ['Device:C_Polarized', 'Capacitor_SMD:CP_Elec_10x10.5', 'electrolytic capacitor 10 mm; 1 is +'],
  L0603: ['Device:L', 'Inductor_SMD:L_0603_1608Metric', 'small coil'],
  L1210: ['Device:L', 'Inductor_SMD:L_1210_3225Metric', 'coil 3.2 x 2.5 mm'],
  L_4MM: ['Device:L', 'Inductor_SMD:L_Changjiang_FNR4030S', 'power coil 4 x 4 mm, 1 to 2 A'],
  L_6MM: ['Device:L', 'Inductor_SMD:L_Changjiang_FNR6045S', 'power coil 6 x 6 mm, 2 to 4 A'],
  L_12MM: ['Device:L', 'Inductor_SMD:L_12x12mm_H8mm', 'power coil 12 x 12 mm, 3 to 10 A'],
  FB0603: ['Device:FerriteBead', 'Inductor_SMD:L_0603_1608Metric', 'ferrite bead'],
  LED0603: ['Device:LED', 'LED_SMD:LED_0603_1608Metric', 'LED; 1 is the cathode, 2 the anode'],
  LED0805: ['Device:LED', 'LED_SMD:LED_0805_2012Metric', 'LED; 1 is the cathode, 2 the anode'],
  D_SOD123: ['Device:D', 'Diode_SMD:D_SOD-123', 'diode up to 0.3 A; 1 is the cathode, 2 the anode'],
  D_SMA: ['Device:D', 'Diode_SMD:D_SMA', 'diode up to 1 A; 1 is the cathode, 2 the anode'],
  SCHOTTKY_SOD123: ['Device:D_Schottky', 'Diode_SMD:D_SOD-123', 'Schottky diode up to 1 A; 1 is the cathode, 2 the anode'],
  SCHOTTKY_SMA: ['Device:D_Schottky', 'Diode_SMD:D_SMA', 'Schottky diode up to 2 A; 1 is the cathode, 2 the anode'],
  SCHOTTKY_SMC: ['Device:D_Schottky', 'Diode_SMD:D_SMC', 'Schottky diode up to 5 A; 1 is the cathode, 2 the anode'],
  ZENER_SOD123: ['Device:D_Zener', 'Diode_SMD:D_SOD-123', 'Zener diode; 1 is the cathode, 2 the anode'],
  TVS_SMA: ['Device:D_TVS', 'Diode_SMD:D_SMA', 'surge protector for both directions, 400 W'],
  TVS_SMB: ['Device:D_TVS', 'Diode_SMD:D_SMB', 'surge protector for both directions, 600 W'],
  POLYFUSE1206: ['Device:Polyfuse', 'Fuse:Fuse_1206_3216Metric', 'fuse that resets itself'],
  FUSE1206: ['Device:Fuse', 'Fuse:Fuse_1206_3216Metric', 'fuse'],
  CRYSTAL_3225: ['Device:Crystal_GND24', 'Crystal:Crystal_SMD_3225-4Pin_3.2x2.5mm', 'crystal 3.2 x 2.5 mm; 1 and 3 are the crystal, 2 and 4 ground'],
  CRYSTAL_HC49: ['Device:Crystal', 'Crystal:Crystal_SMD_HC49-SD', 'crystal, low can'],
  BUTTON: ['Switch:SW_Push', 'Button_Switch_SMD:SW_SPST_TL3342', 'push button, surface mount'],
  BUTTON_THT: ['Switch:SW_Push', 'Button_Switch_THT:SW_PUSH_6mm', 'push button 6 mm, through holes'],
  SLIDE_SWITCH: ['Switch:SW_SPDT', 'Button_Switch_THT:SW_Slide_SPDT_Straight_CK_OS102011MS2Q', 'slide switch; 2 is the middle contact, which joins 1 or 3'],
  POT_9MM: ['Device:R_Potentiometer', 'Potentiometer_THT:Potentiometer_Alps_RK09K_Single_Vertical', 'rotary potentiometer; 2 is the wiper'],
  TRIMMER: ['Device:R_Potentiometer_Trim', 'Potentiometer_THT:Potentiometer_Bourns_3296W_Vertical', 'trimmer; 2 is the wiper'],
  BUZZER: ['Device:Buzzer', 'Buzzer_Beeper:Buzzer_12x9.5RM7.6', 'buzzer 12 mm; 1 is +'],
  NTC0603: ['Device:Thermistor_NTC', 'Resistor_SMD:R_0603_1608Metric', 'temperature sensor resistor (NTC)'],
  USB_C: ['Connector:USB_C_Receptacle_USB2.0_16P', 'Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12', 'USB-C socket for USB 2.0. Pins: A4 A9 B4 B9 VBUS; A1 A12 B1 B12 GND; A5 CC1; B5 CC2; A6 B6 D+; A7 B7 D-; A8 B8 not needed; SH shield'],
  BARREL_JACK: ['Connector:Barrel_Jack_Switch', 'Connector_BarrelJack:BarrelJack_Horizontal', 'DC jack 5.5 mm; 1 is the middle pin, 2 the sleeve, 3 the switch to the sleeve'],
  COIN_CELL: ['Device:Battery_Cell', 'Battery:BatteryHolder_Keystone_3034_1x20mm', 'holder for a CR2032; 1 is +'],
  TEST_POINT: ['Connector:TestPoint', 'TestPoint:TestPoint_Pad_D1.5mm', 'test point; pin 1'],
};

/** Connectors that come in many sizes: HEADER_6, HEADER_2x5, SCREW_2, JST_PH_4. Pins count from 1. */
const pad = (n: number) => String(n).padStart(2, '0');
export function ordinary(name: string): Ordinary | null {
  if (Object.hasOwn(ORDINARY, name)) return ORDINARY[name];
  const m = name.match(/^(HEADER_2x|HEADER_|SCREW_|JST_PH_)(\d{1,2})$/);
  const n = Number(m?.[2]);
  switch (m?.[1]) {
    case 'HEADER_':
      return n >= 1 && n <= 20 ? [`Connector_Generic:Conn_01x${pad(n)}`, `Connector_PinHeader_2.54mm:PinHeader_1x${pad(n)}_P2.54mm_Vertical`, `pin header, ${n} pins in a row`] : null;
    case 'HEADER_2x':
      return n >= 2 && n <= 20 ? [`Connector_Generic:Conn_02x${pad(n)}_Odd_Even`, `Connector_PinHeader_2.54mm:PinHeader_2x${pad(n)}_P2.54mm_Vertical`, `pin header, 2 rows of ${n}`] : null;
    case 'SCREW_':
      return n >= 2 && n <= 6 ? [`Connector:Screw_Terminal_01x${pad(n)}`, `TerminalBlock_Phoenix:TerminalBlock_Phoenix_MKDS-1,5-${n}-5.08_1x${pad(n)}_P5.08mm_Horizontal`, `screw terminal, ${n} ways, 5.08 mm`] : null;
    case 'JST_PH_':
      return n >= 2 && n <= 8 ? [`Connector_Generic:Conn_01x${pad(n)}`, `Connector_JST:JST_PH_S${n}B-PH-K_1x${pad(n)}_P2.00mm_Horizontal`, `JST PH plug connector, ${n} ways, for batteries and cables`] : null;
  }
  return null;
}

/** For the model. */
export const ORDINARY_TEXT = [
  ...Object.entries(ORDINARY).map(([k, [, , say]]) => `${k}: ${say}`),
  'HEADER_n (n = 1 to 20): pin header 2.54 mm; HEADER_2xn (n = 2 to 20): two rows, odd pins in one, even in the other; SCREW_n (n = 2 to 6): screw terminal 5.08 mm; JST_PH_n (n = 2 to 8): plug for a battery or cable. Their pins count from 1.',
  'Resistors, ceramic capacitors, coils, ferrites, fuses and buttons have pins 1 and 2.',
].join('\n');
