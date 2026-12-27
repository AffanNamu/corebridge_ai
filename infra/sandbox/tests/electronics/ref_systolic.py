N = 4


class Reference:
    def __init__(self):
        self.reset()

    def reset(self):
        self.taking, self.columns, self.wait, self.result = False, [], 0, [0] * (N * N)

    def outputs(self, i):
        out = {"in_ready": self.taking, "done": self.wait == 1}
        # The result is only promised from done until the next start.
        if self.result is not None:
            out["c_flat"] = join(self.result, 24)
        return out

    def clock(self, i):
        if self.taking:
            if i["in_valid"]:
                self.columns.append((split(i["a_col"], 8, N, True), split(i["b_row"], 8, N, True)))
                if len(self.columns) == N:
                    self.taking, self.wait = False, 9
        elif self.wait:
            self.wait -= 1
            if self.wait == 1:
                self.result = [sum(a[r] * b[c] for a, b in self.columns) for r in range(N) for c in range(N)]
        elif i["start"]:
            self.taking, self.columns, self.result = True, [], None
