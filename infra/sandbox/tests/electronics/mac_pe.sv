// One processing element of an output-stationary systolic array: int8 x int8, accumulated in ACC_W bits.
module mac_pe #(
  parameter int DATA_W = 8,
  parameter int ACC_W  = 24
) (
  input  logic                     clk,
  input  logic                     rst_n,
  input  logic                     clear,
  input  logic                     valid_in,
  input  logic signed [DATA_W-1:0] a_in,
  input  logic signed [DATA_W-1:0] b_in,
  output logic                     valid_out,
  output logic signed [DATA_W-1:0] a_out,
  output logic signed [DATA_W-1:0] b_out,
  output logic signed [ACC_W-1:0]  acc
);
  logic signed [2*DATA_W-1:0] product;
  assign product = a_in * b_in;

  always_ff @(posedge clk) begin
    if (!rst_n) begin
      valid_out <= 1'b0;
      a_out     <= '0;
      b_out     <= '0;
      acc       <= '0;
    end else begin
      valid_out <= valid_in;
      a_out     <= a_in;
      b_out     <= b_in;
      if (clear)         acc <= '0;
      else if (valid_in) acc <= acc + ACC_W'(product);
    end
  end
endmodule
