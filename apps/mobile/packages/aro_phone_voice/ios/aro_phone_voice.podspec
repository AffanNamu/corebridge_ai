Pod::Spec.new do |s|
  s.name             = 'aro_phone_voice'
  s.version          = '1.0.0'
  s.summary          = "Runs ARO's speech model on the phone."
  s.homepage         = 'https://github.com/AffanNamu/corebridge_ai'
  s.license          = { :type => 'Proprietary', :text => 'Part of the ARO app.' }
  s.author           = 'ARO Group'
  s.source           = { :path => '.' }
  s.source_files     = 'Classes/**/*.{h,hpp,mm}'
  s.public_header_files = 'Classes/AroPhoneVoicePlugin.h'
  s.private_header_files = 'Classes/engine.hpp'
  s.dependency 'Flutter'
  # Microsoft's own build (AroOnnxRuntime.podspec, named in the Podfile).
  s.dependency 'AroOnnxRuntime', '1.28.0'
  s.frameworks       = 'AVFoundation'
  s.platform         = :ios, '15.0'
  s.static_framework = true
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => 'i386',
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++17',
    'GCC_ENABLE_CPP_EXCEPTIONS' => 'YES',
  }
end
