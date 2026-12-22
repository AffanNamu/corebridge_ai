#import "AroPhoneVoicePlugin.h"
#import <AVFoundation/AVFoundation.h>
#import <onnxruntime/onnxruntime_cxx_api.h>
#include "engine.hpp"

// 16-bit sound with the header that AVAudioPlayer wants.
static NSData* WavOf(NSData* floats) {
  const float* in = static_cast<const float*>(floats.bytes);
  const uint32_t n = static_cast<uint32_t>(floats.length / 4), bytes = n * 2, rate = 24000;
  NSMutableData* out = [NSMutableData dataWithCapacity:44 + bytes];
  auto u32 = [&](uint32_t v) { [out appendBytes:&v length:4]; };
  auto u16 = [&](uint16_t v) { [out appendBytes:&v length:2]; };
  [out appendBytes:"RIFF" length:4]; u32(36 + bytes);
  [out appendBytes:"WAVEfmt " length:8]; u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16);
  [out appendBytes:"data" length:4]; u32(bytes);
  std::vector<int16_t> samples(n);
  for (uint32_t i = 0; i < n; i++) samples[i] = static_cast<int16_t>(fmaxf(-1, fminf(1, in[i])) * 32767);
  [out appendBytes:samples.data() length:bytes];
  return out;
}

@interface AroPhoneVoicePlugin () <AVAudioPlayerDelegate>
@end

@implementation AroPhoneVoicePlugin {
  AVAudioPlayer* _player;
  FlutterResult _playing;
  dispatch_queue_t _work;
  // Made and used on _work; stop() comes from the main thread, so the pointer is guarded.
  std::shared_ptr<aro::Engine> _engine;
}

+ (void)registerWithRegistrar:(NSObject<FlutterPluginRegistrar>*)registrar {
  FlutterMethodChannel* channel = [FlutterMethodChannel methodChannelWithName:@"aro_phone_voice" binaryMessenger:[registrar messenger]];
  [registrar addMethodCallDelegate:[[AroPhoneVoicePlugin alloc] init] channel:channel];
}

- (instancetype)init {
  if (self = [super init]) {
    _work = dispatch_queue_create("aro.phone.voice", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0));
  }
  return self;
}

- (std::shared_ptr<aro::Engine>)engine {
  @synchronized(self) { return _engine; }
}

- (void)setEngine:(std::shared_ptr<aro::Engine>)engine {
  @synchronized(self) { _engine = engine; }
}

// ── playing, on the main thread ──

- (void)played:(BOOL)whole {
  _player.delegate = nil;
  [_player stop];
  _player = nil;
  FlutterResult result = _playing;
  _playing = nil;
  if (result) result(@(whole));
}

- (void)audioPlayerDidFinishPlaying:(AVAudioPlayer*)player successfully:(BOOL)flag {
  if (player == _player) [self played:YES];
}

- (void)audioPlayerDecodeErrorDidOccur:(AVAudioPlayer*)player error:(NSError*)error {
  if (player == _player) [self played:NO];
}

- (void)play:(NSData*)wave result:(FlutterResult)result {
  [self played:NO];
  NSError* error = nil;
  _player = [[AVAudioPlayer alloc] initWithData:WavOf(wave) error:&error];
  _player.delegate = self;
  if (!_player || ![_player play]) {
    _player = nil;
    return result([FlutterError errorWithCode:@"play" message:error.localizedDescription ?: @"the phone refused the sound" details:nil]);
  }
  _playing = [result copy];
}

- (void)handleMethodCall:(FlutterMethodCall*)call result:(FlutterResult)result {
  NSDictionary* with = [call.arguments isKindOfClass:[NSDictionary class]] ? call.arguments : @{};
  void (^answer)(id) = ^(id value) { dispatch_async(dispatch_get_main_queue(), ^{ result(value); }); };
  if ([call.method isEqualToString:@"load"]) {
    NSString* path = with[@"path"];
    int threads = [with[@"threads"] intValue];
    dispatch_async(_work, ^{
      try {
        [self setEngine:nullptr];
        [self setEngine:std::make_shared<aro::Engine>(std::string(path.fileSystemRepresentation), threads)];
        answer(nil);
      } catch (const std::exception& e) {
        answer([FlutterError errorWithCode:@"load" message:@(e.what()) details:nil]);
      }
    });
  } else if ([call.method isEqualToString:@"say"]) {
    NSData* sounds = [(FlutterStandardTypedData*)with[@"sounds"] data];
    NSData* style = [(FlutterStandardTypedData*)with[@"style"] data];
    float speed = [with[@"speed"] floatValue];
    dispatch_async(_work, ^{
      auto engine = [self engine];
      if (!engine) return answer([FlutterError errorWithCode:@"say" message:@"not loaded" details:nil]);
      try {
        const int64_t* s = static_cast<const int64_t*>(sounds.bytes);
        const float* v = static_cast<const float*>(style.bytes);
        aro::Speech made = engine->say(std::vector<int64_t>(s, s + sounds.length / 8), std::vector<float>(v, v + style.length / 4), speed);
        NSData* wave = [NSData dataWithBytes:made.wave.data() length:made.wave.size() * 4];
        NSData* lengths = [NSData dataWithBytes:made.lengths.data() length:made.lengths.size() * 4];
        answer(@{@"wave" : [FlutterStandardTypedData typedDataWithFloat32:wave], @"lengths" : [FlutterStandardTypedData typedDataWithFloat32:lengths]});
      } catch (const std::exception& e) {
        answer([FlutterError errorWithCode:@"say" message:@(e.what()) details:nil]);
      }
    });
  } else if ([call.method isEqualToString:@"play"]) {
    [self play:[(FlutterStandardTypedData*)with[@"wave"] data] result:result];
  } else if ([call.method isEqualToString:@"silence"]) {
    [self played:NO];
    result(nil);
  } else if ([call.method isEqualToString:@"goOn"]) {
    [_player play];
    result(nil);
  } else if ([call.method isEqualToString:@"where"]) {
    // What is played now is heard a little later, with wireless headphones much later.
    double at = _player ? fmax(0, _player.currentTime - AVAudioSession.sharedInstance.outputLatency) : 0;
    result(@[ @(at), @(_player != nil && _player.playing) ]);
  } else if ([call.method isEqualToString:@"stop"]) {
    if (auto engine = [self engine]) engine->stop();
    result(nil);
  } else if ([call.method isEqualToString:@"close"]) {
    if (auto engine = [self engine]) engine->stop();
    dispatch_async(_work, ^{
      [self setEngine:nullptr];
      answer(nil);
    });
  } else {
    result(FlutterMethodNotImplemented);
  }
}

@end
