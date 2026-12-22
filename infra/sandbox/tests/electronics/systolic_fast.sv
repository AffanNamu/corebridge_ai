// Optimised: the product of each element is kept in a register of its own, so multiplying and adding take a clock cycle each.
// N x N int8 matrix multiplier: C = A x B. One row of A-columns and B-rows enters per cycle; the array skews them itself.
module systolic #(
  parameter int N      = 4,
  parameter int DATA_W = 8,
  parameter int ACC_W  = 24
) (
  input  logic                              clk,
  input  logic                              rst_n,
  input  logic                              start,
  input  logic                              in_valid,
  input  logic [N*DATA_W-1:0]               a_col,
  input  logic [N*DATA_W-1:0]               b_row,
  output logic                              in_ready,
  output logic                              done,
  output logic [N*N*ACC_W-1:0]              c_flat
);
  localparam int CNT_W = $clog2(3*N + 1);
  typedef enum logic [1:0] {IDLE, LOAD, DRAIN, FINISH} state_t;
  state_t           state;
  logic [CNT_W-1:0] count;
  logic             take, clear;

  assign in_ready = (state == LOAD);
  assign take     = in_ready && in_valid;
  assign clear    = (state == IDLE) && start;
  assign done     = (state == FINISH);

  always_ff @(posedge clk) begin
    if (!rst_n) begin
      state <= IDLE;
      count <= '0;
    end else begin
      case (state)
        IDLE:  if (start) begin state <= LOAD; count <= '0; end
        LOAD:  if (take) begin
                 if (count == CNT_W'(N - 1)) begin state <= DRAIN; count <= '0; end
                 else count <= count + 1'b1;
               end
        DRAIN: if (count == CNT_W'(2*N - 1)) state <= FINISH;
               else count <= count + 1'b1;
        FINISH: state <= IDLE;
        default: state <= IDLE;
      endcase
    end
  end

  logic signed [DATA_W-1:0] a_w [N][N+1];
  logic signed [DATA_W-1:0] b_w [N+1][N];
  logic                     v_w [N][N+1];

  for (genvar i = 0; i < N; i++) begin : g_skew
    if (i == 0) begin : g_direct
      assign a_w[0][0] = a_col[0 +: DATA_W];
      assign b_w[0][0] = b_row[0 +: DATA_W];
      assign v_w[0][0] = take;
    end else begin : g_delay
      logic [i*DATA_W-1:0] a_sr, b_sr;
      logic [i-1:0]        v_sr;
      always_ff @(posedge clk) begin
        if (!rst_n) begin
          a_sr <= '0; b_sr <= '0; v_sr <= '0;
        end else begin
          a_sr <= (i*DATA_W)'({a_sr, a_col[i*DATA_W +: DATA_W]});
          b_sr <= (i*DATA_W)'({b_sr, b_row[i*DATA_W +: DATA_W]});
          v_sr <= i'({v_sr, take});
        end
      end
      assign a_w[i][0] = a_sr[(i-1)*DATA_W +: DATA_W];
      assign b_w[0][i] = b_sr[(i-1)*DATA_W +: DATA_W];
      assign v_w[i][0] = v_sr[i-1];
    end
  end

  for (genvar r = 0; r < N; r++) begin : g_row
    for (genvar c = 0; c < N; c++) begin : g_col
      logic signed [ACC_W-1:0] acc;
      systolic_pe #(.DATA_W(DATA_W), .ACC_W(ACC_W)) pe (
        .clk, .rst_n, .clear,
        .valid_in(v_w[r][c]), .a_in(a_w[r][c]), .b_in(b_w[r][c]),
        .valid_out(v_w[r][c+1]), .a_out(a_w[r][c+1]), .b_out(b_w[r+1][c]), .acc(acc)
      );
      assign c_flat[(r*N + c)*ACC_W +: ACC_W] = acc;
    end
  end
endmodule

// mac_pe with a register between the multiplication and the addition. The sum is ready one cycle later, which the last
// cycle of DRAIN, unused until now, takes up: done comes at the same time as before.
module systolic_pe #(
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

  always_ff @(posedge clk) begin
    if (!rst_n) begin
      valid_out <= 1'b0;
      a_out     <= '0;
      b_out     <= '0;
      product   <= '0;
      acc       <= '0;
    end else begin
      valid_out <= valid_in;
      a_out     <= a_in;
      b_out     <= b_in;
      product   <= a_in * b_in;
      if (clear)          acc <= '0;
      else if (valid_out) acc <= acc + ACC_W'(product);
    end
  end
endmodule
