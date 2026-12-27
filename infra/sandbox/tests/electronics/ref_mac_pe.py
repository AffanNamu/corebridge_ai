class Reference:
    def __init__(self):
        self.reset()

    def reset(self):
        self.valid, self.a, self.b, self.total = 0, 0, 0, 0

    def outputs(self, i):
        return {"valid_out": self.valid, "a_out": self.a, "b_out": self.b, "acc": self.total}

    def clock(self, i):
        self.valid, self.a, self.b = i["valid_in"], i["a_in"], i["b_in"]
        if i["clear"]:
            self.total = 0
        elif i["valid_in"]:
            self.total = signed(self.total + i["a_in"] * i["b_in"], 24)
