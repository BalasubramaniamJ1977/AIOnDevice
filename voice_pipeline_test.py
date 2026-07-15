"""
Voice pipeline test for local Ollama models (qwen3, gemma3).

Pipeline:  mic --> STT (faster-whisper) --> LLM (Ollama) --> TTS (pyttsx3)

Note: qwen3/gemma3 are TEXT models. They cannot transcribe or synthesize
audio themselves; this script wraps them with on-device STT and TTS so you
can talk to them and hear their replies.

Install dependencies:
    pip install requests sounddevice soundfile faster-whisper pyttsx3

Usage:
    python voice_pipeline_test.py                # full voice loop (mic + speakers)
    python voice_pipeline_test.py --text         # type instead of speaking
    python voice_pipeline_test.py --seconds 8    # longer mic recording
"""

import argparse
import re
import sys
import time

import requests

# Windows consoles often default to cp1252, which can't print emoji
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

OLLAMA_URL = "http://localhost:11434"
MODELS = ["qwen3:latest", "gemma3:latest"]
WHISPER_SIZE = "base"       # tiny / base / small — bigger = more accurate, slower
SAMPLE_RATE = 16000


# ---------------------------------------------------------------- STT

def record_audio(seconds: int, path: str = "input.wav") -> str:
    import sounddevice as sd
    import soundfile as sf

    print(f"\n🎤 Recording for {seconds} seconds — speak now...")
    audio = sd.rec(int(seconds * SAMPLE_RATE), samplerate=SAMPLE_RATE,
                   channels=1, dtype="float32")
    sd.wait()
    sf.write(path, audio, SAMPLE_RATE)
    print("   Recording done.")
    return path


_whisper_model = None

def speech_to_text(wav_path: str) -> str:
    global _whisper_model
    from faster_whisper import WhisperModel

    if _whisper_model is None:
        print(f"   Loading Whisper '{WHISPER_SIZE}' model (first run downloads it)...")
        _whisper_model = WhisperModel(WHISPER_SIZE, device="cpu", compute_type="int8")

    segments, _info = _whisper_model.transcribe(wav_path, beam_size=5)
    text = " ".join(seg.text.strip() for seg in segments).strip()
    return text


# ---------------------------------------------------------------- TTS

def text_to_speech(text: str, save_path: str | None = None) -> None:
    import pyttsx3

    engine = pyttsx3.init()          # Windows SAPI, offline
    engine.setProperty("rate", 175)
    if save_path:
        engine.save_to_file(text, save_path)
    engine.say(text)
    engine.runAndWait()
    engine.stop()


# ---------------------------------------------------------------- LLM

def ask_ollama(model: str, prompt: str) -> str:
    payload = {
        "model": model,
        "messages": [
            {"role": "system",
             "content": "You are a voice assistant. Reply in 1-3 short "
                        "sentences of plain spoken English. No markdown, "
                        "no lists, no code."},
            {"role": "user", "content": prompt},
        ],
        "stream": False,
    }
    resp = requests.post(f"{OLLAMA_URL}/api/chat", json=payload, timeout=300)
    if resp.status_code >= 500:
        # GPU inference can crash (CUDA errors) — retry on CPU
        print("   ⚠️ GPU inference failed, retrying on CPU...")
        payload["options"] = {"num_gpu": 0}
        resp = requests.post(f"{OLLAMA_URL}/api/chat", json=payload, timeout=300)
    resp.raise_for_status()
    answer = resp.json()["message"]["content"]
    # qwen3 emits <think>...</think> reasoning — strip it before speaking
    answer = re.sub(r"<think>.*?</think>", "", answer, flags=re.DOTALL)
    return answer.strip()


def check_ollama() -> list[str]:
    try:
        resp = requests.get(f"{OLLAMA_URL}/api/tags", timeout=5)
        resp.raise_for_status()
    except requests.ConnectionError:
        sys.exit("❌ Ollama is not running. Start it with:  ollama serve")
    return [m["name"] for m in resp.json().get("models", [])]


# ---------------------------------------------------------------- main

def main() -> None:
    parser = argparse.ArgumentParser(description="Voice test for Ollama models")
    parser.add_argument("--text", action="store_true",
                        help="type the prompt instead of using the microphone")
    parser.add_argument("--seconds", type=int, default=5,
                        help="mic recording length (default 5)")
    args = parser.parse_args()

    available = check_ollama()
    print(f"Ollama is up. Models available: {available}")

    # --- get the question (voice or typed) ---
    if args.text:
        prompt = input("\nType your question: ").strip()
    else:
        wav = record_audio(args.seconds)
        t0 = time.perf_counter()
        prompt = speech_to_text(wav)
        print(f"   STT took {time.perf_counter() - t0:.1f}s")
        print(f'📝 You said: "{prompt}"')
        if not prompt:
            sys.exit("Nothing was transcribed — try again closer to the mic, "
                     "or rerun with --text.")

    # --- run the same question through both models ---
    for model in MODELS:
        if model not in available:
            print(f"\n⚠️  {model} not found in Ollama, skipping.")
            continue

        print(f"\n{'=' * 60}\n🤖 Asking {model} ...")
        t0 = time.perf_counter()
        answer = ask_ollama(model, prompt)
        print(f"   LLM took {time.perf_counter() - t0:.1f}s")
        print(f"💬 {model}: {answer}")

        print("🔊 Speaking the reply...")
        out_wav = f"reply_{model.split(':')[0]}.wav"
        text_to_speech(answer, save_path=out_wav)
        print(f"   Saved audio to {out_wav}")

    print("\n✅ Done.")


if __name__ == "__main__":
    main()
