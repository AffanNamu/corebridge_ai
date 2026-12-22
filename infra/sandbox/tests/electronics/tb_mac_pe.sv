`timescale 1ns/1ps
module tb_mac_pe;
  logic               clk = 0, rst_n = 0, clear = 0, valid_in = 0, valid_out;
  logic signed [7:0]  a_in = 0, b_in = 0, a_out, b_out;
  logic signed [23:0] acc;
  mac_pe dut (.*);
  always #5 clk = ~clk;

  int model = 0, bad = 0, seed = 1;
  logic signed [7:0] was_a, was_b;
  logic              was_v;
  task automatic step(input logic c, input logic v, input logic signed [7:0] a, input logic signed [7:0] b);
    clear = c; valid_in = v; a_in = a; b_in = b;
    was_a = a; was_b = b; was_v = v;
    @(negedge clk);
    if (c) model = 0; else if (v) model += int'(a) * int'(b);
    if (acc !== 24'(model) || a_out !== was_a || b_out !== was_b || valid_out !== was_v) bad++;
  endtask
  task automatic report(input string name);
    if (bad == 0) $display("ARO_CHECK PASS %s", name);
    else $display("ARO_CHECK FAIL %s (%0d wrong, expected %0d, got %0d) at %0t", name, bad, model, acc, $time);
    bad = 0;
  endtask

  initial begin
    repeat (2) @(negedge clk);
    if (acc !== 0 || valid_out !== 0 || a_out !== 0 || b_out !== 0) bad++;
    report("R4 zero after reset");
    rst_n = 1;
    step(0, 1, 3, 4); step(0, 1, -5, 6);
    report("R1 adds signed products");
    step(0, 0, 100, 100);
    report("R1 holds its sum without valid");
    step(1, 1, 7, 7);
    report("R1 clear wins over a new value");
    repeat (4) step(0, 1, -128, -128);
    report("R2 largest positive sum");
    step(1, 0, 0, 0);
    repeat (4) step(0, 1, -128, 127);
    report("R2 largest negative sum");
    repeat (400) step(4'($random(seed)) == 0, 2'($random(seed)) != 0, 8'($random(seed)), 8'($random(seed)));
    report("R1 400 random steps");
    $display("ARO_END");
    $finish;
  end
endmodule
