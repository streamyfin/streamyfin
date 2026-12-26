Pod::Spec.new do |s|
  s.name           = 'SystemLog'
  s.version        = '1.0.0'
  s.summary        = 'Write the app log to the system log'
  s.description    = 'Writes a line to unified logging (os.Logger), iOS and tvOS, so the app log can be read live and collected from a device.'
  s.author         = ''
  s.homepage       = 'https://github.com/streamyfin/streamyfin'
  s.platforms      = { :ios => '15.1', :tvos => '15.1' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,mm,swift}"
end
