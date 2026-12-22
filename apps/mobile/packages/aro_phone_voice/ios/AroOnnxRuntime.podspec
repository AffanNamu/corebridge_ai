# ONNX Runtime (MIT) as Microsoft publishes it on NuGet. Microsoft's own CocoaPods name (onnxruntime-c) downloads from
# download.onnxruntime.ai, which has not worked since November 2026.
Pod::Spec.new do |s|
  s.name     = 'AroOnnxRuntime'
  s.version  = '1.28.0'
  s.summary  = 'ONNX Runtime, the official iOS build from NuGet.'
  s.homepage = 'https://www.nuget.org/packages/Microsoft.ML.OnnxRuntime/1.28.0'
  s.license  = { :type => 'MIT', :file => 'LICENSE' }
  s.author   = 'Microsoft Corporation'
  s.source   = {
    :http => 'https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/1.28.0/microsoft.ml.onnxruntime.1.28.0.nupkg',
    :type => 'zip',
    :sha256 => '769d1d3ea8ab6cd69f737c9dd4d4462aa4ad0ccfa106eaf506efc40d7bead5db',
  }
  s.platform = :ios, '15.0'
  s.prepare_command = <<-CMD
    unzip -qo runtimes/ios/native/onnxruntime.xcframework.zip
    rm -rf runtimes build buildTransitive
  CMD
  s.vendored_frameworks = 'onnxruntime.xcframework'
  s.preserve_paths = 'LICENSE'
  s.library = 'c++'
  s.frameworks = 'Foundation', 'Accelerate'
  s.weak_frameworks = 'CoreML'
end
