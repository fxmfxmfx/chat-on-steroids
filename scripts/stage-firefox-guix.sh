#!/bin/sh
set -eu

cd -P -- "$(dirname -- "$0")/.."
source_dir="${XDG_STATE_HOME:-$HOME/.local/state}/chat-on-steroids-fork/profile/lib/chat-on-steroids/resources/extension"
target_dir="release/firefox-installed"

if [ ! -r "$source_dir/manifest.json" ]; then
    printf 'CoS extension not found in the Guix fork profile: %s\n' "$source_dir" >&2
    exit 1
fi

node scripts/stage-firefox-extension.mjs "$target_dir" "$source_dir"
printf 'Build: %s\n' "$(cat "$target_dir/build-stamp.txt")"
printf 'Open about:debugging#/runtime/this-firefox and reload the add-on, or load this manifest:\n%s/%s/manifest.json\nThen refresh the ChatGPT tab.\n' "$PWD" "$target_dir"
