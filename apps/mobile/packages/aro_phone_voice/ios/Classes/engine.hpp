// The speech model with ONNX Runtime. Plain C++, so that it can be tested on any computer (scripts/voice/engine_test.cc).
#pragma once
#include <array>
#include <atomic>
#include <cstdint>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <vector>

namespace aro {
struct Speech {
  std::vector<float> wave, lengths;
};

class Engine {
 public:
  Engine(const std::string& path, int threads) : env_(ORT_LOGGING_LEVEL_ERROR, "aro") {
    Ort::SessionOptions options;
    options.SetIntraOpNumThreads(threads);
    options.SetGraphOptimizationLevel(GraphOptimizationLevel::ORT_ENABLE_ALL);
    // Threads that wait must not eat the battery between two sentences.
    options.AddConfigEntry("session.intra_op.allow_spinning", "0");
    session_ = std::make_unique<Ort::Session>(env_, path.c_str(), options);
  }

  Speech say(std::vector<int64_t> sounds, std::vector<float> style, float speed) {
    if (style.size() != 256 || sounds.empty() || sounds.size() > 512) throw std::runtime_error("wrong size");
    auto run = std::make_shared<Ort::RunOptions>();
    {
      std::lock_guard<std::mutex> lock(mutex_);
      run_ = run;
    }
    auto memory = Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault);
    const std::array<int64_t, 2> a{1, static_cast<int64_t>(sounds.size())}, b{1, 256};
    const std::array<int64_t, 1> c{1};
    std::vector<Ort::Value> in;
    in.push_back(Ort::Value::CreateTensor<int64_t>(memory, sounds.data(), sounds.size(), a.data(), a.size()));
    in.push_back(Ort::Value::CreateTensor<float>(memory, style.data(), style.size(), b.data(), b.size()));
    in.push_back(Ort::Value::CreateTensor<float>(memory, &speed, 1, c.data(), c.size()));
    const char* names[] = {"input_ids", "style", "speed"};
    const char* wanted[] = {"waveform", "durations"};
    auto out = session_->Run(*run, names, in.data(), in.size(), wanted, 2);
    return {copy(out[0]), copy(out[1])};
  }

  void stop() {
    std::lock_guard<std::mutex> lock(mutex_);
    if (run_) run_->SetTerminate();
  }

 private:
  static std::vector<float> copy(const Ort::Value& v) {
    const float* p = v.GetTensorData<float>();
    return std::vector<float>(p, p + v.GetTensorTypeAndShapeInfo().GetElementCount());
  }
  Ort::Env env_;
  std::unique_ptr<Ort::Session> session_;
  std::mutex mutex_;
  std::shared_ptr<Ort::RunOptions> run_;
};
}  // namespace aro
