// Rules for one processing element, for every possible input.
module fv_mac_pe (
  input logic              clk,
  input logic              rst_n,
  input logic              clear,
  input logic              valid_in,
  input logic signed [7:0] a_in,
  input logic signed [7:0] b_in
);
  logic               valid_out;
  logic signed [7:0]  a_out, b_out;
  logic signed [23:0] acc;
  mac_pe u (.*);

  logic started = 0;
  logic signed [15:0] product;
  assign product = a_in * b_in;
  always_ff @(posedge clk) begin
    started <= 1;
    if (!started) assume (!rst_n);
    if (started) begin
      if (!$past(rst_n)) R4_reset_clears: assert (acc == 0 && !valid_out && a_out == 0 && b_out == 0);
      else begin
        R3_passes_values_on_after_one_cycle: assert (a_out == $past(a_in) && b_out == $past(b_in) && valid_out == $past(valid_in));
        if ($past(clear)) R1_clear_gives_zero: assert (acc == 0);
        else if ($past(valid_in)) R1_adds_the_exact_product: assert (acc == $past(acc) + 24'($past(product)));
        else R1_holds_the_sum: assert (acc == $past(acc));
      end
    end
    negative_sum: cover (started && acc < 0);
  end
endmodule
