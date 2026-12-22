`timescale 1ns/1ps
module tb_systolic;
  localparam int N = 4, W = 8, AW = 24;
  logic clk = 0, rst_n = 0, start = 0, in_valid = 0, in_ready, done;
  logic [N*W-1:0] a_col = '0, b_row = '0;
  logic [N*N*AW-1:0] c_flat;
  systolic dut (.*);
  always #5 clk = ~clk;
  int a [N][N], b [N][N], want, got, bad, waited, seed;
  task automatic multiply(input string name, input int stall);
    @(negedge clk) start = 1; @(negedge clk) start = 0;
    for (int k = 0; k < N; k++) begin
      if (stall != 0) repeat (k % 3) @(negedge clk);
      in_valid = 1;
      for (int i = 0; i < N; i++) begin a_col[i*W +: W] = a[i][k][W-1:0]; b_row[i*W +: W] = b[k][i][W-1:0]; end
      @(negedge clk) in_valid = 0; a_col = 32'hdeadbeef; b_row = 32'h7f80ff01;
    end
    waited = 0;
    while (done !== 1'b1 && waited < 100) begin @(negedge clk); waited++; end
    bad = (waited >= 100) ? 1 : 0;
    for (int i = 0; i < N; i++) for (int j = 0; j < N; j++) begin
      want = 0; for (int k = 0; k < N; k++) want += a[i][k] * b[k][j];
      got = $signed(c_flat[(i*N + j)*AW +: AW]);
      if (got !== want) bad++;
    end
    if (bad == 0) $display("ARO_CHECK PASS %s", name); else $display("ARO_CHECK FAIL %s (%0d wrong) at %0t", name, bad, $time);
    repeat (2) @(negedge clk);
  endtask
  initial begin
    repeat (3) @(negedge clk);
    if (done === 1'b0 && in_ready === 1'b0 && c_flat === '0) $display("ARO_CHECK PASS R4 idle and zero after reset"); else $display("ARO_CHECK FAIL R4 idle and zero after reset");
    rst_n = 1;
    foreach (a[i, j]) begin a[i][j] = (i == j) ? 1 : 0; b[i][j] = i*4 + j - 8; end
    multiply("R1 identity matrix", 0);
    foreach (a[i, j]) begin a[i][j] = -128; b[i][j] = -128; end
    multiply("R2 largest positive sums", 0);
    foreach (a[i, j]) begin a[i][j] = -128; b[i][j] = 127; end
    multiply("R2 largest negative sums", 0);
    seed = 11;
    for (int t = 0; t < 20; t++) begin
      foreach (a[i, j]) begin a[i][j] = $signed(8'($random(seed))); b[i][j] = $signed(8'($random(seed))); end
      multiply($sformatf("R1 R3 random matrices %0d%s", t, (t % 2) ? " with pauses" : ""), t % 2);
    end
    $display("ARO_END"); $finish;
  end
endmodule
