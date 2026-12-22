// Runs the phone's speech engine (apps/mobile/packages/aro_phone_voice/ios/Classes/engine.hpp) on a computer.
//   engine_test <model.onnx> <style: 256 floats, raw> <out.f32> <lengths.f32> <sound numbers ...>
// Also checks that a sentence can be broken off and that the engine still speaks afterwards.
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <thread>
#include <onnxruntime/onnxruntime_cxx_api.h>
#include "engine.hpp"

int main(int n, char** v) {
  using clock = std::chrono::steady_clock;
  auto since = [](clock::time_point t) { return std::chrono::duration<double>(clock::now() - t).count(); };
  std::vector<float> style(256);
  std::ifstream(v[2], std::ios::binary).read(reinterpret_cast<char*>(style.data()), 1024);
  std::vector<int64_t> sounds;
  for (int i = 5; i < n; i++) sounds.push_back(std::atoll(v[i]));
  auto t = clock::now();
  aro::Engine engine(v[1], 2);
  std::printf("load %.2f s\n", since(t));
  t = clock::now();
  bool broken = false;
  std::thread late([&] { std::this_thread::sleep_for(std::chrono::milliseconds(150)); engine.stop(); });
  try { engine.say(sounds, style, 1); } catch (const std::exception&) { broken = true; }
  late.join();
  std::printf("broken off: %s after %.2f s\n", broken ? "yes" : "NO", since(t));
  t = clock::now();
  auto s = engine.say(sounds, style, 1);
  float sum = 0;
  for (float d : s.lengths) sum += d;
  std::printf("said %.2f s of sound in %.2f s; %zu sounds -> %zu lengths, together %.2f s\n", s.wave.size() / 24000.0, since(t), sounds.size(), s.lengths.size(), sum / 40);
  std::ofstream(v[3], std::ios::binary).write(reinterpret_cast<char*>(s.wave.data()), s.wave.size() * 4);
  std::ofstream(v[4], std::ios::binary).write(reinterpret_cast<char*>(s.lengths.data()), s.lengths.size() * 4);
  return broken && s.lengths.size() == sounds.size() ? 0 : 1;
}
