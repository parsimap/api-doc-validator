window.onload = function () {
  window.ui = SwaggerUIBundle({
    urls: [
      { url: 'specs/v1.json', name: 'Version 1' },
      { url: 'https://docs.example.test/api/specs/v2.json', name: 'Version 2' },
    ],
    'urls.primaryName': 'Version 2',
    dom_id: '#swagger-ui',
    presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
    layout: 'StandaloneLayout',
  });
};
