'use client';

import { useState, useEffect, useRef } from 'react';
import { getGeminiClient } from '@/lib/gemini';
import { LiveServerMessage, Modality } from '@google/genai';
import { Mic, MicOff, X, Loader2 } from 'lucide-react';
import { motion } from 'motion/react';

interface LiveVoiceModeProps {
  onClose: () => void;
}

export default function LiveVoiceMode({ onClose }: LiveVoiceModeProps) {
  const [isConnecting, setIsConnecting] = useState(true);
  const [isConnected, setIsConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(0);

  const sessionRef = useRef<any>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const playbackQueueRef = useRef<Float32Array[]>([]);
  const isPlayingRef = useRef(false);
  const nextPlayTimeRef = useRef(0);

  useEffect(() => {
    startLiveSession();
    return () => {
      cleanup();
    };
  }, []);

  const cleanup = () => {
    if (sessionRef.current) {
      try { sessionRef.current.close(); } catch (e) {}
    }
    if (processorRef.current) {
      processorRef.current.disconnect();
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach(track => track.stop());
    }
    if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
      audioContextRef.current.close();
    }
  };

  const startLiveSession = async () => {
    try {
      setIsConnecting(true);
      setError(null);

      const ai = getGeminiClient();
      
      // Request microphone access
      const stream = await navigator.mediaDevices.getUserMedia({ audio: {
        sampleRate: 16000,
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
      } });
      mediaStreamRef.current = stream;

      const audioContext = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      audioContextRef.current = audioContext;

      const source = audioContext.createMediaStreamSource(stream);
      const processor = audioContext.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;

      source.connect(processor);
      processor.connect(audioContext.destination);

      const sessionPromise = ai.live.connect({
        model: "gemini-3.1-flash-live-preview",
        callbacks: {
          onopen: () => {
            setIsConnecting(false);
            setIsConnected(true);
            
            processor.onaudioprocess = (e) => {
              if (isMuted) return;
              
              const inputData = e.inputBuffer.getChannelData(0);
              
              // Calculate volume for UI
              let sum = 0;
              for (let i = 0; i < inputData.length; i++) {
                sum += inputData[i] * inputData[i];
              }
              const rms = Math.sqrt(sum / inputData.length);
              setVolume(Math.min(1, rms * 10)); // Scale up for visibility

              // Convert Float32Array to Int16Array
              const pcm16 = new Int16Array(inputData.length);
              for (let i = 0; i < inputData.length; i++) {
                const s = Math.max(-1, Math.min(1, inputData[i]));
                pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
              }

              // Convert to base64
              const uint8 = new Uint8Array(pcm16.buffer);
              let binary = '';
              for (let i = 0; i < uint8.byteLength; i++) {
                binary += String.fromCharCode(uint8[i]);
              }
              const base64Data = btoa(binary);

              sessionPromise.then((session) => {
                session.sendRealtimeInput({
                  audio: { data: base64Data, mimeType: 'audio/pcm;rate=16000' }
                });
              });
            };
          },
          onmessage: async (message: LiveServerMessage) => {
            const base64Audio = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
            if (base64Audio) {
              playAudio(base64Audio);
            }
            if (message.serverContent?.interrupted) {
              playbackQueueRef.current = [];
              isPlayingRef.current = false;
            }
          },
          onerror: (err) => {
            console.error("Live API Error:", err);
            setError("Connection error occurred.");
            setIsConnected(false);
            setIsConnecting(false);
          },
          onclose: () => {
            setIsConnected(false);
            setIsConnecting(false);
          }
        },
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: "Zephyr" } },
          },
          systemInstruction: "You are WALTER, a helpful, friendly conversational AI assistant. Keep your answers concise and conversational.",
        },
      });

      sessionRef.current = await sessionPromise;

    } catch (err: any) {
      console.error("Failed to start live session:", err);
      setError(err.message || "Failed to access microphone or connect to AI.");
      setIsConnecting(false);
    }
  };

  const playAudio = (base64Data: string) => {
    if (!audioContextRef.current) return;
    
    const binaryString = atob(base64Data);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    
    // The data is PCM16 at 24000Hz (Live API default output rate)
    const pcm16 = new Int16Array(bytes.buffer);
    const float32 = new Float32Array(pcm16.length);
    for (let i = 0; i < pcm16.length; i++) {
      float32[i] = pcm16[i] / (pcm16[i] < 0 ? 0x8000 : 0x7FFF);
    }
    
    playbackQueueRef.current.push(float32);
    scheduleNextAudio();
  };

  const scheduleNextAudio = () => {
    if (!audioContextRef.current || isPlayingRef.current || playbackQueueRef.current.length === 0) return;
    
    isPlayingRef.current = true;
    const audioData = playbackQueueRef.current.shift()!;
    
    const audioBuffer = audioContextRef.current.createBuffer(1, audioData.length, 24000);
    audioBuffer.getChannelData(0).set(audioData);
    
    const source = audioContextRef.current.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(audioContextRef.current.destination);
    
    const currentTime = audioContextRef.current.currentTime;
    const startTime = Math.max(currentTime, nextPlayTimeRef.current);
    
    source.start(startTime);
    nextPlayTimeRef.current = startTime + audioBuffer.duration;
    
    source.onended = () => {
      isPlayingRef.current = false;
      scheduleNextAudio();
    };
  };

  return (
    <div className="fixed inset-0 bg-black/90 z-50 flex flex-col items-center justify-center text-white backdrop-blur-sm">
      <button 
        onClick={onClose}
        className="absolute top-6 right-6 p-3 bg-white/10 hover:bg-white/20 rounded-full transition-colors"
      >
        <X size={24} />
      </button>

      <div className="flex flex-col items-center justify-center flex-1 w-full max-w-md p-6 text-center">
        <h2 className="text-3xl font-bold mb-2">WALTER Voice</h2>
        <p className="text-gray-400 mb-12">
          {isConnecting ? "Connecting..." : isConnected ? "Listening..." : "Disconnected"}
        </p>

        {error && (
          <div className="bg-red-500/20 text-red-300 p-4 rounded-lg mb-8 max-w-sm">
            {error}
          </div>
        )}

        <div className="relative w-48 h-48 flex items-center justify-center mb-12">
          {/* Pulsing background based on volume */}
          {isConnected && !isMuted && (
            <motion.div 
              className="absolute inset-0 bg-blue-500 rounded-full opacity-20"
              animate={{ scale: 1 + volume * 2 }}
              transition={{ type: 'spring', bounce: 0, duration: 0.1 }}
            />
          )}
          
          <div className={`w-32 h-32 rounded-full flex items-center justify-center z-10 transition-colors ${
            isConnecting ? 'bg-gray-700' : 
            isConnected ? (isMuted ? 'bg-red-600' : 'bg-blue-600') : 
            'bg-gray-800'
          }`}>
            {isConnecting ? (
              <Loader2 size={48} className="animate-spin" />
            ) : isMuted ? (
              <MicOff size={48} />
            ) : (
              <Mic size={48} />
            )}
          </div>
        </div>

        {isConnected && (
          <button
            onClick={() => setIsMuted(!isMuted)}
            className={`px-8 py-4 rounded-full font-semibold text-lg transition-colors ${
              isMuted ? 'bg-white text-black hover:bg-gray-200' : 'bg-white/10 hover:bg-white/20 text-white'
            }`}
          >
            {isMuted ? "Unmute" : "Mute"}
          </button>
        )}
        
        {!isConnected && !isConnecting && !error && (
          <button
            onClick={startLiveSession}
            className="px-8 py-4 bg-blue-600 hover:bg-blue-700 rounded-full font-semibold text-lg transition-colors"
          >
            Reconnect
          </button>
        )}
      </div>
    </div>
  );
}
