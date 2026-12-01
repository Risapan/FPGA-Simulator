#!/usr/bin/env bash
# Run the Morse testbench in Icarus Verilog.
set -e
cd "$(dirname "$0")"
iverilog -g2005 -Wall -Wno-timescale -o tb.vvp ../rtl/morse_top.v tb_morse_top.v
vvp tb.vvp | tail -3
rm -f tb.vvp
