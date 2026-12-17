import {createdBundledHighlighter} from 'shiki/core';
import {createJavaScriptRegexEngine} from 'shiki/engine/javascript';

// Streamdown checks this registry before requesting a grammar. Other fenced
// code still has the ordinary text renderer, line numbers and copy controls.
const languages = {
  bash:()=>import('shiki/langs/shellscript.mjs'),
  c:()=>import('shiki/langs/c.mjs'),
  cpp:()=>import('shiki/langs/cpp.mjs'),
  csharp:()=>import('shiki/langs/csharp.mjs'),
  css:()=>import('shiki/langs/css.mjs'),
  diff:()=>import('shiki/langs/diff.mjs'),
  go:()=>import('shiki/langs/go.mjs'),
  html:()=>import('shiki/langs/html.mjs'),
  java:()=>import('shiki/langs/java.mjs'),
  javascript:()=>import('shiki/langs/javascript.mjs'),
  json:()=>import('shiki/langs/json.mjs'),
  jsx:()=>import('shiki/langs/jsx.mjs'),
  kotlin:()=>import('shiki/langs/kotlin.mjs'),
  markdown:()=>import('shiki/langs/markdown.mjs'),
  php:()=>import('shiki/langs/php.mjs'),
  powershell:()=>import('shiki/langs/powershell.mjs'),
  python:()=>import('shiki/langs/python.mjs'),
  ruby:()=>import('shiki/langs/ruby.mjs'),
  rust:()=>import('shiki/langs/rust.mjs'),
  sql:()=>import('shiki/langs/sql.mjs'),
  swift:()=>import('shiki/langs/swift.mjs'),
  toml:()=>import('shiki/langs/toml.mjs'),
  tsx:()=>import('shiki/langs/tsx.mjs'),
  typescript:()=>import('shiki/langs/typescript.mjs'),
  xml:()=>import('shiki/langs/xml.mjs'),
  yaml:()=>import('shiki/langs/yaml.mjs'),
};
export const bundledLanguages = {
  ...languages, sh:languages.bash, shell:languages.bash, shellscript:languages.bash,
  'c++':languages.cpp, cs:languages.csharp, 'c#':languages.csharp,
  js:languages.javascript, ts:languages.typescript, md:languages.markdown,
  py:languages.python, ps1:languages.powershell, rs:languages.rust, yml:languages.yaml,
};
export const createHighlighter = createdBundledHighlighter({
  langs:bundledLanguages,
  themes:{
    'github-light':()=>import('shiki/themes/github-light.mjs'),
    'github-dark':()=>import('shiki/themes/github-dark.mjs'),
  },
  engine:()=>createJavaScriptRegexEngine(),
});
