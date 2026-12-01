// node tools/export-morse.mjs — writes the Vivado-ready Morse project files (100 MHz) from js/morse.js
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { morseRtl, morseXdc } from '../js/morse.js';
import { xdcLine, XDC_CLOCK } from '../js/components.js';
const root = fileURLToPath(new URL('../projects/morse-nexys-a7/', import.meta.url));
writeFileSync(root + 'rtl/morse_top.v', morseRtl({ clkHz: '100_000_000' }));
writeFileSync(root + 'constraints/nexys_a7_morse.xdc', morseXdc(xdcLine, XDC_CLOCK));
console.log('wrote rtl/morse_top.v and constraints/nexys_a7_morse.xdc');
