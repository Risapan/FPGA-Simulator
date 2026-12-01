// tb_morse_top.v — self-checking testbench (Icarus Verilog / Vivado xsim)
//   iverilog -g2005 -o tb ../rtl/morse_top.v tb_morse_top.v && vvp tb
// Uses a 1 kHz clock and a 10-cycle Morse unit so the whole run takes ~30k cycles.
`timescale 1us/1ns
module tb_morse_top;
  localparam UNIT = 10;
  reg clk = 0, rstn = 0, btnu = 0, btnc = 0, btnd = 0;
  reg [7:0] sw = 0;
  reg ext_key = 0;
  wire [15:0] led; wire [6:0] seg; wire dp; wire [7:0] an; wire [2:1] ja;
  wire r16, g16, b16, r17, g17, b17;

  morse_top #(.CLK_HZ(1000), .UNIT_MS(UNIT)) dut (
    .CLK100MHZ(clk), .CPU_RESETN(rstn), .BTNU(btnu), .BTNC(btnc), .BTND(btnd), .SW(sw), .JB(ext_key),
    .LED(led), .LED16_R(r16), .LED16_G(g16), .LED16_B(b16), .LED17_R(r17), .LED17_G(g17), .LED17_B(b17),
    .SEG(seg), .DP(dp), .AN(an), .JA(ja));

  always #500 clk = ~clk;   // 1 kHz

  integer pass = 0, fail = 0;
  task check(input [5:0] got, input [5:0] exp, input [8*24-1:0] what);
    begin
      if (got === exp) pass = pass + 1;
      else begin fail = fail + 1; $display("FAIL %0s: got %0d expected %0d", what, got, exp); end
    end
  endtask
  task cycles(input integer n); begin repeat (n) @(posedge clk); end endtask
  task send_char(input [5:0] sel);           // loopback: encoder → decoder
    begin
      sw = 8'h80 | sel;
      btnu = 1; cycles(20); btnu = 0;
      wait (dut.e_state == 0); cycles(2);   // letter is committed 2 units into the 3-unit gap
      // (waiting longer than 5 units here would correctly be decoded as a word space)
    end
  endtask
  task key(input integer mark, input integer space);   // manual straight key on BTNC
    begin btnc = 1; cycles(mark); btnc = 0; cycles(space); end
  endtask

  integer k;
  initial begin
    cycles(5); rstn = 1; cycles(5);

    // 1) loopback: send S O S
    send_char(18); check(dut.t0, 19, "loopback S");
    send_char(14); check(dut.t0, 15, "loopback O");
    send_char(18); check(dut.t0, 19, "loopback S #2");
    check(dut.t2, 19, "text scrolls (t2 = S)");
    check(dut.t1, 15, "text scrolls (t1 = O)");

    // 2) longest characters: digits 0 and 9
    send_char(26); check(dut.t0, 27, "loopback 0 (-----)");
    send_char(35); check(dut.t0, 36, "loopback 9 (----.)");

    // 3) word gap inserts a blank
    cycles(6 * UNIT); check(dut.t0, 0, "word space");
    check(dut.t1, 36, "previous char kept");

    // 4) manual keying on BTNC: A = .-   (dot 1 unit, dash 3 units)
    sw = 8'h00;
    key(UNIT, UNIT); key(3 * UNIT, 4 * UNIT);
    check(dut.t0, 1, "manual A (.-)");
    // ragged human timing: dot 0.6 u, dash 2.6 u, gaps 1.3 u → still K (-.-)
    key(26, 13); key(6, 13); key(26, 40);
    check(dut.t0, 11, "manual K, sloppy timing");

    // 5) external key on Pmod JB1: E = .
    ext_key = 1; cycles(UNIT); ext_key = 0; cycles(4 * UNIT);
    check(dut.t0, 5, "external key E");

    // 6) six dots is not a character → error code
    for (k = 0; k < 6; k = k + 1) key(UNIT, UNIT);
    cycles(3 * UNIT); check(dut.t0, 37, "invalid pattern → -");
    if (r16 !== 1'b1) begin fail = fail + 1; $display("FAIL red flash on error"); end else pass = pass + 1;

    // 7) display: exactly one anode low at a time, AN7 shows the selected character
    sw = 8'h00;   // A
    wait (dut.digit == 7); #1;
    if (an !== 8'b0111_1111) begin fail = fail + 1; $display("FAIL AN7 select: %b", an); end else pass = pass + 1;
    if (seg !== ~7'b1110111) begin fail = fail + 1; $display("FAIL glyph A: %b", seg); end else pass = pass + 1;

    // 8) BTND clears the text
    btnd = 1; cycles(5); btnd = 0; cycles(5);
    check(dut.t0, 0, "clear t0"); check(dut.t1, 0, "clear t1");

    // 9) encoder timing on JA1: S = three 1-unit marks
    sw = 8'd18; btnu = 1; cycles(20); btnu = 0;
    wait (ja[1] == 1); k = 0;
    while (ja[1] == 1) begin @(posedge clk); #1; k = k + 1; end   // #1: sample after the NBA update
    if (k !== UNIT) begin fail = fail + 1; $display("FAIL dot length %0d cycles", k); end else pass = pass + 1;

    $display("%0d passed, %0d failed", pass, fail);
    if (fail == 0) $display("ALL TESTS PASSED");
    $finish;
  end
  initial begin #60_000_000; $display("TIMEOUT"); $finish; end
endmodule
