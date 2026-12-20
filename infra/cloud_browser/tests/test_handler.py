import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import handler  # noqa: E402

TOKEN = "arob_" + "a" * 40
URL = "https://proj.supabase.co/functions/v1/aro-bridge"


class CloudBrowserHandler(unittest.TestCase):
    def test_input_checks(self):
        self.assertEqual(handler.check({"url": URL, "token": TOKEN}), "")
        self.assertIn("https", handler.check({"url": "http://x/aro-bridge", "token": TOKEN}))
        self.assertIn("token", handler.check({"url": URL, "token": "nope"}))
        self.assertIn("token", handler.check({"url": URL, "token": TOKEN + " --evil"}))
        self.assertEqual(handler.handler({"input": {"url": URL}})["error"], "token must be a bridge token.")

    def test_environment_carries_the_token_and_bounded_limits(self):
        env = handler.bridge_env({"url": URL, "token": TOKEN, "idle_seconds": 5, "max_minutes": 999})
        self.assertEqual(env["ARO_CLOUD_TOKEN"], TOKEN)
        self.assertEqual(env["ARO_CLOUD_IDLE_SECONDS"], "30")
        self.assertEqual(env["ARO_CLOUD_MAX_MINUTES"], "120")
        self.assertEqual(handler.bridge_env({"url": URL, "token": TOKEN, "idle_seconds": "x"})["ARO_CLOUD_IDLE_SECONDS"], "180")

    def test_logs_never_show_the_token(self):
        self.assertEqual(handler.scrub(f"poll {TOKEN} ok", TOKEN), "poll [token] ok")


if __name__ == "__main__":
    unittest.main()
