#!/bin/sh
# Local evidence only. Never expose the unified log over the test server.
# The GPU process can report other tabs. Match by time and source count.
set -eu
/usr/bin/log show --style compact --last 30m --predicate '
  subsystem == "com.apple.WebKit" AND (
    (process == "Safari" AND (
      eventMessage CONTAINS "AudioSampleDataConverter::updateBufferedAmount" OR
      eventMessage CONTAINS "BaseAudioContext::createMediaStreamSource" OR
      eventMessage CONTAINS "AudioSampleDataSource::pullSamples" OR
      eventMessage CONTAINS "MediaStream::startProducingData"
    )) OR
    (process == "com.apple.WebKit.GPU" AND (
      eventMessage CONTAINS "CoreAudioCaptureUnit::setStoredVPIOUnit" OR
      eventMessage CONTAINS "CoreAudioCaptureUnit::deallocateStoredVPIOUnit"
    ))
  )
' | awk '
  /MediaStream::startProducingData/ {print $1, $2, "mic stream started"}
  /::createMediaStreamSource/ {print $1, $2, "Web Audio input attached"}
  /::setStoredVPIOUnit/ {print $1, $2, "voice processing unit stored"}
  /::deallocateStoredVPIOUnit/ {print $1, $2, "voice processing unit released"}
  /::pullSamples.*not completely in range/ {print $1, $2, "mic read outside available frames"}
  /::updateBufferedAmount/ {time = $1 " " $2; sub(/^.*::updateBufferedAmount /, ""); print time, $0}'
