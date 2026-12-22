// Rules for the whole array, for every possible input.
module fv_systolic (
  input logic        clk,
  input logic        rst_n,
  input logic        start,
  input logic        in_valid,
  input logic [31:0] a_col,
  input logic [31:0] b_row
);
  logic         in_ready, done;
  logic [383:0] c_flat;
  systolic u (.*);

  logic       started = 0;
  logic [2:0] taken   = 0;  // columns accepted since the start
  logic [3:0] since   = 0;  // cycles since the last of them
  always_ff @(posedge clk) begin
    started <= 1;
    if (!started) assume (!rst_n);
    if (!rst_n) begin
      taken <= 0;
      since <= 0;
    end else begin
      if (done) taken <= 0;
      else if (in_ready && in_valid) taken <= taken + 1;
      if (taken == 4 && !done) since <= since + 1;
      else since <= 0;
    end
    if (started && rst_n) begin
      R3_ready_and_done_never_together: assert (!(in_ready && done));
      R3_never_more_than_four_columns: assert (taken <= 4 && !(in_ready && taken == 4));
      R3_done_only_after_four_columns: assert (!done || taken == 4);
      R5_done_exactly_nine_cycles_after_the_last_column: assert (done == (taken == 4 && since == 8));
      if ($past(rst_n) && $past(done)) R3_done_lasts_one_cycle: assert (!done);
    end
    if (started && !$past(rst_n)) R4_reset_clears_everything: assert (!done && !in_ready && c_flat == 0);
    whole_multiplication: cover (done);
  end
endmodule
