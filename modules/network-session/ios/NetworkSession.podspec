Pod::Spec.new do |s|
  s.name           = 'NetworkSession'
  s.version        = '1.0.0'
  s.summary        = 'The URLSession configuration of the requests JavaScript makes'
  s.description    = 'Configures the sessions of React Native and expo/fetch at launch, before their first request.'
  s.author         = 'Streamyfin'
  s.homepage       = 'https://github.com/streamyfin/streamyfin'
  s.platforms      = {
    :ios => '16.4',
    :tvos => '16.4'
  }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'Expo'
  s.dependency 'ExpoModulesCore'
  s.dependency 'React-Core'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_VERSION' => '5.9'
  }

  s.source_files = "*.{h,m,mm,swift}"
end
