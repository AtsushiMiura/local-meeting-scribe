import { afterEach, describe, expect, it, vi } from "vitest";
import { MeetingAudioCapture } from "../src/audio/capture";
import { RecordingTranscript } from "../src/audio/recordingTranscript";
import type { MeetingSession } from "../src/types";

const callbacks = { onLevel: vi.fn(), onChunk: vi.fn() };
afterEach(() => vi.unstubAllGlobals());

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function fakeStream() {
  const track = { stop: vi.fn(), addEventListener: vi.fn() };
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [],
    getAudioTracks: () => [track]
  };
  return { stream, track };
}

describe("recording startup and cancellation", () => {
  it("requests screen sharing immediately and does not open the microphone if sharing is denied", async () => {
    const getUserMedia = vi.fn();
    const getDisplayMedia = vi.fn().mockRejectedValue(new Error("denied"));
    vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia, getUserMedia } });
    const starting = new MeetingAudioCapture().start("hybrid", callbacks);
    expect(getDisplayMedia).toHaveBeenCalledOnce();
    await expect(starting).rejects.toThrow("denied");
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("stops every acquired track when model preparation fails", async () => {
    const mic = fakeStream();
    const screen = fakeStream();
    vi.stubGlobal("navigator", { mediaDevices: {
      getDisplayMedia: async () => screen.stream,
      getUserMedia: async () => mic.stream
    } });
    const prepare = vi.fn().mockRejectedValue(new Error("load failed"));
    await expect(new MeetingAudioCapture().start("hybrid", callbacks, prepare)).rejects.toThrow("load failed");
    expect(mic.track.stop).toHaveBeenCalledOnce();
    expect(screen.track.stop).toHaveBeenCalledOnce();
  });

  it("releases a late microphone grant after a pending start is cancelled", async () => {
    const mic = fakeStream();
    const grant = deferred<typeof mic.stream>();
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => grant.promise } });
    const capture = new MeetingAudioCapture();
    const prepare = vi.fn();
    const starting = capture.start("mic", callbacks, prepare);
    capture.stop();
    grant.resolve(mic.stream);
    await expect(starting).rejects.toThrow();
    expect(mic.track.stop).toHaveBeenCalledOnce();
    expect(prepare).not.toHaveBeenCalled();
  });
});

function meeting(id: string): MeetingSession {
  return {
    id, title: id, createdAt: 0, updatedAt: 0, captureMode: "mic", language: "ja",
    transcriptMode: "clean", summaryMarkdown: "", status: "recording", durationSec: 0
  };
}

const audio = { samples: new Float32Array(16), startSec: 0, endSec: 1 };

describe("recording-owned transcription", () => {
  it("keeps delayed and final chunks bound to their original meeting and index", async () => {
    const delayed = deferred<string>();
    const save = vi.fn().mockResolvedValue(undefined);
    const options = {
      save, correct: (s: string) => s, onError: vi.fn(), onDrop: vi.fn(), onUpdate: vi.fn()
    };
    const a = new RecordingTranscript(meeting("A"), {
      ...options, transcribe: vi.fn().mockReturnValueOnce(delayed.promise).mockResolvedValue("tail")
    });
    a.queue.enqueue(audio);
    a.queue.enqueue(audio);
    const b = new RecordingTranscript(meeting("B"), { ...options, transcribe: async () => "meeting B" });
    b.queue.enqueue(audio);
    await b.queue.waitUntilIdle();
    delayed.resolve("meeting A");
    await a.queue.waitUntilIdle();
    expect(save.mock.calls.map(([chunk, session]) => [chunk.id, session.id, chunk.rawText]))
      .toEqual([["B-0", "B", "meeting B"], ["A-0", "A", "meeting A"], ["A-1", "A", "tail"]]);
  });

  it("discards pending results after emergency stop", async () => {
    const delayed = deferred<string>();
    const save = vi.fn();
    const transcript = new RecordingTranscript(meeting("A"), {
      save, transcribe: () => delayed.promise, correct: (s) => s,
      onError: vi.fn(), onDrop: vi.fn(), onUpdate: vi.fn()
    });
    transcript.queue.enqueue(audio);
    transcript.queue.enqueue(audio);
    transcript.cancel();
    delayed.resolve("discard");
    await transcript.queue.waitUntilIdle();
    expect(save).not.toHaveBeenCalled();
  });
});
