// morse_top.v — FPGA-based Morse code encoder and decoder
// Target: Digilent Nexys A7-100T (Artix-7 XC7A100T-1CSG324C)
//
//  ENCODER  SW[5:0] selects a character (0 = A … 25 = Z, 26 = 0 … 35 = 9), shown on digit AN7.
//           BTNU sends it as Morse on LED15, Pmod JA1 (buzzer) and JA2 (LED). SW6 = auto-repeat.
//  DECODER  Key on BTNC or an external key on Pmod JB1. Mark < 2 units = dot, ≥ 2 units = dash.
//           Silence ≥ 2 units ends a letter, ≥ 5 units inserts a word space.
//           Decoded text scrolls across digits AN5..AN0 (newest on the right).
//  LOOPBACK SW7 feeds the encoder output into the decoder (self-test).
//  OTHER    BTND clears the text, CPU_RESETN (active-low) resets everything.
//           LED0 = key, LED3..1 = symbols so far, LED8..4 = dot/dash pattern (1 = dash),
//           LED16 flashes green (valid letter) / red (unknown pattern), LED17 blue = transmitting.
//
// Timing follows ITU-R M.1677: dot = 1 unit, dash = 3, gap inside a letter = 1,
// between letters = 3, between words = 7.  UNIT_MS = 150 → 8 words per minute.
module morse_top #(
  parameter CLK_HZ  = 100_000_000,   // board clock (WireLab simulates it slowly)
  parameter UNIT_MS = 150            // one Morse unit (dot) in milliseconds
) (
  input  wire        CLK100MHZ,
  input  wire        CPU_RESETN,
  input  wire        BTNU,     // send
  input  wire        BTNC,     // straight key
  input  wire        BTND,     // clear
  input  wire [7:0]  SW,
  input  wire [1:1]  JB,       // external telegraph key
  output wire [15:0] LED,
  output wire        LED16_R, LED16_G, LED16_B,
  output wire        LED17_R, LED17_G, LED17_B,
  output wire [6:0]  SEG,      // {CG..CA}, active-low
  output wire        DP,
  output wire [7:0]  AN,       // digit enables, active-low
  output wire [2:1]  JA        // Morse output: JA1 buzzer, JA2 LED
);
  localparam UNIT     = CLK_HZ / 1000 * UNIT_MS;                          // clocks per unit
  localparam DEBOUNCE = (CLK_HZ / 200 > 2) ? CLK_HZ / 200 : 2;             // 5 ms
  localparam REFRESH  = (CLK_HZ / 8000 > 1) ? CLK_HZ / 8000 : 1;           // ~1 kHz digit scan
  localparam CODE_ERR = 6'd37;

  wire clk = CLK100MHZ;
  wire rst = ~CPU_RESETN;
  reg  tx  = 1'b0;                                   // encoder output (1 = tone on)

  // ───────────── input conditioning: 2-FF synchronisers + debounce ─────────────
  reg [1:0]  sync_send = 2'b00, sync_key = 2'b00, sync_clr = 2'b00;
  reg        send_db = 1'b0, key_db = 1'b0;
  reg [31:0] send_cnt = 0, key_cnt = 0;
  always @(posedge clk) begin
    sync_send <= {sync_send[0], BTNU};
    sync_key  <= {sync_key[0],  BTNC | JB[1] | (SW[7] & tx)};
    sync_clr  <= {sync_clr[0],  BTND};
    if (sync_send[1] != send_db) begin
      if (send_cnt >= DEBOUNCE - 1) begin send_db <= sync_send[1]; send_cnt <= 0; end
      else send_cnt <= send_cnt + 1;
    end else send_cnt <= 0;
    if (sync_key[1] != key_db) begin
      if (key_cnt >= DEBOUNCE - 1) begin key_db <= sync_key[1]; key_cnt <= 0; end
      else key_cnt <= key_cnt + 1;
    end else key_cnt <= 0;
  end
  wire clr = sync_clr[1];

  // ───────────── encoder: character → {len, pattern} ROM ─────────────
  wire [5:0] sel_code = (SW[5:0] < 6'd36) ? SW[5:0] + 6'd1 : CODE_ERR;
  reg  [7:0] enc_key;
  always @(*) begin
    case (sel_code)
      6'd 1: enc_key = 8'b01000001;   // A  .-
      6'd 2: enc_key = 8'b10001000;   // B  -...
      6'd 3: enc_key = 8'b10001010;   // C  -.-.
      6'd 4: enc_key = 8'b01100100;   // D  -..
      6'd 5: enc_key = 8'b00100000;   // E  .
      6'd 6: enc_key = 8'b10000010;   // F  ..-.
      6'd 7: enc_key = 8'b01100110;   // G  --.
      6'd 8: enc_key = 8'b10000000;   // H  ....
      6'd 9: enc_key = 8'b01000000;   // I  ..
      6'd10: enc_key = 8'b10000111;   // J  .---
      6'd11: enc_key = 8'b01100101;   // K  -.-
      6'd12: enc_key = 8'b10000100;   // L  .-..
      6'd13: enc_key = 8'b01000011;   // M  --
      6'd14: enc_key = 8'b01000010;   // N  -.
      6'd15: enc_key = 8'b01100111;   // O  ---
      6'd16: enc_key = 8'b10000110;   // P  .--.
      6'd17: enc_key = 8'b10001101;   // Q  --.-
      6'd18: enc_key = 8'b01100010;   // R  .-.
      6'd19: enc_key = 8'b01100000;   // S  ...
      6'd20: enc_key = 8'b00100001;   // T  -
      6'd21: enc_key = 8'b01100001;   // U  ..-
      6'd22: enc_key = 8'b10000001;   // V  ...-
      6'd23: enc_key = 8'b01100011;   // W  .--
      6'd24: enc_key = 8'b10001001;   // X  -..-
      6'd25: enc_key = 8'b10001011;   // Y  -.--
      6'd26: enc_key = 8'b10001100;   // Z  --..
      6'd27: enc_key = 8'b10111111;   // 0  -----
      6'd28: enc_key = 8'b10101111;   // 1  .----
      6'd29: enc_key = 8'b10100111;   // 2  ..---
      6'd30: enc_key = 8'b10100011;   // 3  ...--
      6'd31: enc_key = 8'b10100001;   // 4  ....-
      6'd32: enc_key = 8'b10100000;   // 5  .....
      6'd33: enc_key = 8'b10110000;   // 6  -....
      6'd34: enc_key = 8'b10111000;   // 7  --...
      6'd35: enc_key = 8'b10111100;   // 8  ---..
      6'd36: enc_key = 8'b10111110;   // 9  ----.
      default: enc_key = 8'b000_00000;
    endcase
  end

  // ───────────── encoder FSM ─────────────
  localparam E_IDLE = 2'd0, E_MARK = 2'd1, E_SPACE = 2'd2, E_LETTER = 2'd3;
  reg [1:0]  e_state = E_IDLE;
  reg [31:0] e_timer = 0;
  reg [2:0]  e_len = 0, e_idx = 0;
  reg [4:0]  e_pat = 0;
  reg        send_prev = 1'b0;
  wire       e_dash = e_pat[e_len - 3'd1 - e_idx];   // current symbol, first symbol first
  wire       send_go = (send_db & ~send_prev) | SW[6];

  always @(posedge clk) begin
    send_prev <= send_db;
    if (rst) begin
      e_state <= E_IDLE; e_timer <= 0; tx <= 1'b0;
    end else begin
      case (e_state)
        E_IDLE: if (send_go && enc_key[7:5] != 3'd0) begin
          e_len <= enc_key[7:5]; e_pat <= enc_key[4:0]; e_idx <= 3'd0;
          e_timer <= 0; tx <= 1'b1; e_state <= E_MARK;
        end
        E_MARK:                                       // tone on for 1 (dot) or 3 (dash) units
          if (e_timer >= (e_dash ? 3 * UNIT : UNIT) - 1) begin
            e_timer <= 0; tx <= 1'b0; e_state <= E_SPACE;
          end else e_timer <= e_timer + 1;
        E_SPACE:                                      // 1-unit gap between symbols
          if (e_timer >= UNIT - 1) begin
            e_timer <= 0;
            if (e_idx + 3'd1 < e_len) begin e_idx <= e_idx + 3'd1; tx <= 1'b1; e_state <= E_MARK; end
            else e_state <= E_LETTER;
          end else e_timer <= e_timer + 1;
        E_LETTER:                                     // +2 units → 3-unit letter gap (+6 → 7-unit word gap when repeating)
          if (e_timer >= (SW[6] ? 6 * UNIT : 2 * UNIT) - 1) begin
            e_timer <= 0; e_state <= E_IDLE;
          end else e_timer <= e_timer + 1;
      endcase
    end
  end

  // ───────────── decoder: {len, pattern} → character ROM ─────────────
  reg [2:0] d_len = 0;
  reg [4:0] d_pat = 0;
  reg [5:0] dec_code;
  always @(*) begin
    case ({d_len, d_pat})
      8'b01000001: dec_code = 6'd 1;   // .-    → A
      8'b10001000: dec_code = 6'd 2;   // -...  → B
      8'b10001010: dec_code = 6'd 3;   // -.-.  → C
      8'b01100100: dec_code = 6'd 4;   // -..   → D
      8'b00100000: dec_code = 6'd 5;   // .     → E
      8'b10000010: dec_code = 6'd 6;   // ..-.  → F
      8'b01100110: dec_code = 6'd 7;   // --.   → G
      8'b10000000: dec_code = 6'd 8;   // ....  → H
      8'b01000000: dec_code = 6'd 9;   // ..    → I
      8'b10000111: dec_code = 6'd10;   // .---  → J
      8'b01100101: dec_code = 6'd11;   // -.-   → K
      8'b10000100: dec_code = 6'd12;   // .-..  → L
      8'b01000011: dec_code = 6'd13;   // --    → M
      8'b01000010: dec_code = 6'd14;   // -.    → N
      8'b01100111: dec_code = 6'd15;   // ---   → O
      8'b10000110: dec_code = 6'd16;   // .--.  → P
      8'b10001101: dec_code = 6'd17;   // --.-  → Q
      8'b01100010: dec_code = 6'd18;   // .-.   → R
      8'b01100000: dec_code = 6'd19;   // ...   → S
      8'b00100001: dec_code = 6'd20;   // -     → T
      8'b01100001: dec_code = 6'd21;   // ..-   → U
      8'b10000001: dec_code = 6'd22;   // ...-  → V
      8'b01100011: dec_code = 6'd23;   // .--   → W
      8'b10001001: dec_code = 6'd24;   // -..-  → X
      8'b10001011: dec_code = 6'd25;   // -.--  → Y
      8'b10001100: dec_code = 6'd26;   // --..  → Z
      8'b10111111: dec_code = 6'd27;   // ----- → 0
      8'b10101111: dec_code = 6'd28;   // .---- → 1
      8'b10100111: dec_code = 6'd29;   // ..--- → 2
      8'b10100011: dec_code = 6'd30;   // ...-- → 3
      8'b10100001: dec_code = 6'd31;   // ....- → 4
      8'b10100000: dec_code = 6'd32;   // ..... → 5
      8'b10110000: dec_code = 6'd33;   // -.... → 6
      8'b10111000: dec_code = 6'd34;   // --... → 7
      8'b10111100: dec_code = 6'd35;   // ---.. → 8
      8'b10111110: dec_code = 6'd36;   // ----. → 9
      default: dec_code = CODE_ERR;
    endcase
  end

  // ───────────── decoder: mark/space timing ─────────────
  reg        key_prev = 1'b0, d_over = 1'b0, d_word = 1'b0, flash_err = 1'b0;
  reg [31:0] d_press = 0, d_idle = 0, flash = 0;
  reg [5:0]  t0 = 0, t1 = 0, t2 = 0, t3 = 0, t4 = 0, t5 = 0;   // text, t0 = newest
  always @(posedge clk) begin
    key_prev <= key_db;
    if (rst || clr) begin
      d_len <= 0; d_pat <= 0; d_over <= 1'b0; d_word <= 1'b0; d_press <= 0; d_idle <= 0;
      t0 <= 0; t1 <= 0; t2 <= 0; t3 <= 0; t4 <= 0; t5 <= 0; flash <= 0;
    end else begin
      if (flash != 0) flash <= flash - 1;
      if (key_db) begin                               // mark: measure it
        d_press <= d_press + 1;
        d_idle  <= 0;
      end else begin
        if (key_prev) begin                           // mark just ended: dot or dash?
          if (d_len == 3'd5) d_over <= 1'b1;          // more than 5 symbols: not a valid character
          else begin
            d_pat <= {d_pat[3:0], (d_press >= 2 * UNIT)};
            d_len <= d_len + 3'd1;
          end
          d_press <= 0;
        end
        if (d_idle != 32'hFFFF_FFFF) d_idle <= d_idle + 1;
        if (d_len != 3'd0 && d_idle == 2 * UNIT) begin          // letter gap → commit character
          t5 <= t4; t4 <= t3; t3 <= t2; t2 <= t1; t1 <= t0;
          t0 <= d_over ? CODE_ERR : dec_code;
          flash_err <= d_over || dec_code == CODE_ERR;
          flash <= 3 * UNIT;
          d_len <= 0; d_pat <= 0; d_over <= 1'b0; d_word <= 1'b1;
        end else if (d_word && d_idle == 5 * UNIT) begin        // word gap → insert a space
          t5 <= t4; t4 <= t3; t3 <= t2; t2 <= t1; t1 <= t0; t0 <= 6'd0;
          d_word <= 1'b0;
        end
      end
    end
  end

  // ───────────── 8-digit multiplexed display ─────────────
  reg [31:0] refresh = 0;
  reg [2:0]  digit = 0;
  always @(posedge clk) begin
    if (refresh >= REFRESH - 1) begin refresh <= 0; digit <= digit + 3'd1; end
    else refresh <= refresh + 1;
  end
  reg [5:0] shown;
  always @(*) begin
    case (digit)
      3'd0: shown = t0;
      3'd1: shown = t1;
      3'd2: shown = t2;
      3'd3: shown = t3;
      3'd4: shown = t4;
      3'd5: shown = t5;
      3'd6: shown = 6'd0;
      default: shown = sel_code;               // AN7: character the encoder will send
    endcase
  end
  reg [6:0] glyph;
  always @(*) begin
    case (shown)
      6'd 1: glyph = 7'b1110111;   // A
      6'd 2: glyph = 7'b1111100;   // B
      6'd 3: glyph = 7'b0111001;   // C
      6'd 4: glyph = 7'b1011110;   // D
      6'd 5: glyph = 7'b1111001;   // E
      6'd 6: glyph = 7'b1110001;   // F
      6'd 7: glyph = 7'b0111101;   // G
      6'd 8: glyph = 7'b1110110;   // H
      6'd 9: glyph = 7'b0110000;   // I
      6'd10: glyph = 7'b0011110;   // J
      6'd11: glyph = 7'b1110101;   // K
      6'd12: glyph = 7'b0111000;   // L
      6'd13: glyph = 7'b0110111;   // M
      6'd14: glyph = 7'b1010100;   // N
      6'd15: glyph = 7'b1011100;   // O
      6'd16: glyph = 7'b1110011;   // P
      6'd17: glyph = 7'b1100111;   // Q
      6'd18: glyph = 7'b1010000;   // R
      6'd19: glyph = 7'b1101101;   // S
      6'd20: glyph = 7'b1111000;   // T
      6'd21: glyph = 7'b0111110;   // U
      6'd22: glyph = 7'b0011100;   // V
      6'd23: glyph = 7'b0101010;   // W
      6'd24: glyph = 7'b1001001;   // X
      6'd25: glyph = 7'b1101110;   // Y
      6'd26: glyph = 7'b1011011;   // Z
      6'd27: glyph = 7'b0111111;   // 0
      6'd28: glyph = 7'b0000110;   // 1
      6'd29: glyph = 7'b1011011;   // 2
      6'd30: glyph = 7'b1001111;   // 3
      6'd31: glyph = 7'b1100110;   // 4
      6'd32: glyph = 7'b1101101;   // 5
      6'd33: glyph = 7'b1111101;   // 6
      6'd34: glyph = 7'b0000111;   // 7
      6'd35: glyph = 7'b1111111;   // 8
      6'd36: glyph = 7'b1101111;   // 9
      CODE_ERR: glyph = 7'b1000000;   // -
      default: glyph = 7'b0000000;    // blank
    endcase
  end
  assign SEG = ~glyph;                                        // active-low cathodes
  assign AN  = ~(8'b0000_0001 << digit);                      // one digit at a time
  assign DP  = ~(digit == 3'd7 && e_state != E_IDLE);         // AN7 dot = sending

  // ───────────── indicators ─────────────
  assign LED     = {tx, 6'b000000, d_pat, d_len, key_db};
  assign LED16_G = (flash != 0) && !flash_err;
  assign LED16_R = (flash != 0) && flash_err;
  assign LED16_B = 1'b0;
  assign LED17_R = 1'b0;
  assign LED17_G = 1'b0;
  assign LED17_B = tx;
  assign JA      = {tx, tx};
endmodule
