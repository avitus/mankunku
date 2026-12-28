#!/bin/sh
# Read only Safari Web Audio input and converter events. Omit process and stream IDs.
set -eu
/usr/bin/log show --style compact --last 10m --predicate '
  process == "Safari" AND subsystem == "com.apple.WebKit" AND
  (eventMessage CONTAINS "AudioSampleDataConverter::updateBufferedAmount" OR
   eventMessage CONTAINS "BaseAudioContext::createMediaStreamSource")
' | awk '/::createMediaStreamSource/ {print $1, $2, "input opened"}
         /::updateBufferedAmount/ {time = $1 " " $2; sub(/^.*::updateBufferedAmount /, ""); print time, $0}'
