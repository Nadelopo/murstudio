// Потоком и его дорожками владеет контроллер сессии.
export function createMicrophone(stream: MediaStream) {
  const [track] = stream.getAudioTracks()
  const samples = new Float32Array(2048)
  const context = new AudioContext()
  let source: MediaStreamAudioSourceNode | undefined
  let analyser: AnalyserNode | undefined
  let closed = false

  function close() {
    if (closed) return

    closed = true
    samples.fill(0)
    source?.disconnect()
    analyser?.disconnect()
    context.close().catch(() => {})
  }

  try {
    source = context.createMediaStreamSource(stream)
    analyser = context.createAnalyser()
    analyser.fftSize = samples.length
    // AnalyserNode работает без подключения к destination.
    source.connect(analyser)

    const ready = context.state === 'running' ? Promise.resolve() : context.resume()
    return {
      ready: ready.catch(error => {
        close()
        throw error
      }),
      read() {
        if (closed || !analyser || context.state !== 'running' || track?.readyState !== 'live' || track.muted) {
          return samples.fill(0)
        }

        analyser.getFloatTimeDomainData(samples)
        return samples
      },
      close,
    }
  } catch (error) {
    close()
    throw error
  }
}
