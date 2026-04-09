'use client';

import { useState, useRef, useEffect } from 'react';
import { getGeminiClient, ChatMessage, ModelType, callGoogleAssistant } from '@/lib/gemini';
import { Type } from '@google/genai';
import { Send, Mic, Image as ImageIcon, Video, Settings, MapPin, Search, Brain, Volume2 } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { motion, AnimatePresence } from 'motion/react';
import LiveVoiceMode from '@/components/LiveVoiceMode';

export default function WalterApp() {
  const [messages, setMessages] = useState<ChatMessage[]>([
    { id: '1', role: 'model', text: 'Hello! I am WALTER, your conversational AI assistant. How can I help you today?' }
  ]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [showVoiceMode, setShowVoiceMode] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Options
  const [useSearch, setUseSearch] = useState(false);
  const [useMaps, setUseMaps] = useState(false);
  const [highThinking, setHighThinking] = useState(false);
  const [fastMode, setFastMode] = useState(false);
  const [location, setLocation] = useState<{ latitude: number; longitude: number } | null>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    if (useMaps && !location) {
      if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (position) => {
            setLocation({
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
            });
          },
          (error) => {
            console.error("Error getting location:", error);
            setUseMaps(false);
          }
        );
      } else {
        setUseMaps(false);
      }
    }
  }, [useMaps, location]);

  const handleSend = async () => {
    if (!input.trim()) return;

    const newUserMessage: ChatMessage = { id: Date.now().toString(), role: 'user', text: input };
    setMessages(prev => [...prev, newUserMessage]);
    setInput('');
    setIsLoading(true);

    const modelId: ModelType = highThinking ? 'gemini-3.1-pro-preview' : (fastMode ? 'gemini-3.1-flash-lite-preview' : 'gemini-3-flash-preview');

    try {
      const ai = getGeminiClient();
      const contents = [...messages, newUserMessage].filter(m => m.role !== 'system').map(m => ({
        role: m.role,
        parts: [{ text: m.text }]
      }));

      const tools: any[] = [];
      if (useSearch) tools.push({ googleSearch: {} });
      if (useMaps) tools.push({ googleMaps: {} });

      tools.push({
        functionDeclarations: [
          {
            name: "handoffToGoogleAssistant",
            description: "Hand off the user's query to Google Assistant when WALTER cannot fulfill it, lacks real-time info, or if the user explicitly asks for Google Assistant.",
            parameters: {
              type: Type.OBJECT,
              properties: {
                query: { type: Type.STRING, description: "The query to send to Google Assistant" }
              },
              required: ["query"]
            }
          }
        ]
      });

      const config: any = {};
      if (tools.length > 0) {
        config.tools = tools;
        config.toolConfig = { includeServerSideToolInvocations: true };
      }
      
      if (useMaps && location) {
        config.toolConfig = {
          ...config.toolConfig,
          retrievalConfig: {
            latLng: {
              latitude: location.latitude,
              longitude: location.longitude
            }
          }
        };
      }

      if (highThinking && modelId === 'gemini-3.1-pro-preview') {
        config.thinkingConfig = { thinkingLevel: 2 }; // ThinkingLevel.HIGH is 2 in enum, but let's just use the string or enum if imported
      }

      const responseStream = await ai.models.generateContentStream({
        model: modelId,
        contents,
        config: Object.keys(config).length > 0 ? config : undefined,
      });

      const modelMessageId = (Date.now() + 1).toString();
      setMessages(prev => [...prev, { id: modelMessageId, role: 'model', text: '', isStreaming: true }]);

      let fullText = '';
      let groundingUrls: { uri: string; title: string }[] = [];
      let functionCallDetected = false;
      let assistantQuery = "";

      for await (const chunk of responseStream) {
        const c = chunk as any;
        
        if (c.functionCalls && c.functionCalls.length > 0) {
          const call = c.functionCalls[0];
          if (call.name === 'handoffToGoogleAssistant') {
            functionCallDetected = true;
            assistantQuery = call.args.query || input;
            break;
          }
        }

        if (c.text) {
          fullText += c.text;
          setMessages(prev => prev.map(m => m.id === modelMessageId ? { ...m, text: fullText } : m));
        }
        
        if (c.candidates?.[0]?.groundingMetadata?.groundingChunks) {
           const chunks = c.candidates[0].groundingMetadata.groundingChunks;
           chunks.forEach((chunk: any) => {
             if (chunk.web?.uri && chunk.web?.title) {
               groundingUrls.push({ uri: chunk.web.uri, title: chunk.web.title });
             } else if (chunk.maps?.uri && chunk.maps?.title) {
               groundingUrls.push({ uri: chunk.maps.uri, title: chunk.maps.title });
             }
           });
        }
      }

      if (functionCallDetected) {
        setMessages(prev => prev.map(m => m.id === modelMessageId ? { ...m, text: fullText + (fullText ? '\n\n' : '') + '*Handing off to Google Assistant...*', isStreaming: false } : m));
        
        try {
          const assistantResponse = await callGoogleAssistant(assistantQuery);
          setMessages(prev => [...prev, {
            id: Date.now().toString(),
            role: 'model',
            name: 'Google Assistant',
            text: assistantResponse.text,
            groundingUrls: assistantResponse.groundingUrls
          }]);
        } catch (e) {
          console.error("Assistant error:", e);
          setMessages(prev => [...prev, {
            id: Date.now().toString(),
            role: 'model',
            name: 'Google Assistant',
            text: "Sorry, I couldn't reach Google Assistant at the moment."
          }]);
        }
      } else {
        setMessages(prev => prev.map(m => m.id === modelMessageId ? { ...m, isStreaming: false, groundingUrls: groundingUrls.length > 0 ? groundingUrls : undefined } : m));
      }

    } catch (error) {
      console.error("Error generating response:", error);
      setMessages(prev => [...prev, { id: Date.now().toString(), role: 'model', text: 'Sorry, I encountered an error processing your request.' }]);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="flex flex-col h-screen bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100 font-sans">
      {/* Header */}
      <header className="flex items-center justify-between p-4 bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 shadow-sm z-10">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 bg-blue-600 rounded-full flex items-center justify-center text-white font-bold text-lg">W</div>
          <h1 className="text-xl font-bold tracking-tight">WALTER</h1>
        </div>
        <div className="flex gap-2">
          <button 
            onClick={() => setUseSearch(!useSearch)}
            className={`p-2 rounded-full transition-colors ${useSearch ? 'bg-blue-100 text-blue-600 dark:bg-blue-900 dark:text-blue-300' : 'hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-500'}`}
            title="Search Grounding"
          >
            <Search size={20} />
          </button>
          <button 
            onClick={() => setUseMaps(!useMaps)}
            className={`p-2 rounded-full transition-colors ${useMaps ? 'bg-green-100 text-green-600 dark:bg-green-900 dark:text-green-300' : 'hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-500'}`}
            title="Maps Grounding"
          >
            <MapPin size={20} />
          </button>
          <button 
            onClick={() => setHighThinking(!highThinking)}
            className={`p-2 rounded-full transition-colors ${highThinking ? 'bg-purple-100 text-purple-600 dark:bg-purple-900 dark:text-purple-300' : 'hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-500'}`}
            title="High Thinking (Complex Tasks)"
          >
            <Brain size={20} />
          </button>
        </div>
      </header>

      {/* Chat Area */}
      <main className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
        <div className="max-w-3xl mx-auto space-y-6">
          <AnimatePresence initial={false}>
            {messages.map((msg) => (
              <motion.div
                key={msg.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div className={`max-w-[85%] sm:max-w-[75%] rounded-2xl p-4 ${
                  msg.role === 'user' 
                    ? 'bg-blue-600 text-white rounded-br-sm' 
                    : 'bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-bl-sm shadow-sm'
                }`}>
                  {msg.role === 'model' && (
                    <div className="flex items-center gap-2 mb-2 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      {msg.name === 'Google Assistant' ? (
                        <>
                          <div className="w-5 h-5 bg-gradient-to-br from-blue-500 via-red-500 to-yellow-500 rounded-full flex items-center justify-center text-white text-[10px] font-bold">G</div>
                          Google Assistant
                        </>
                      ) : (
                        <>
                          <div className="w-5 h-5 bg-blue-600 rounded-full flex items-center justify-center text-white text-[10px]">W</div>
                          WALTER
                        </>
                      )}
                    </div>
                  )}
                  <div className={`prose prose-sm sm:prose-base dark:prose-invert max-w-none ${msg.role === 'user' ? 'text-white prose-p:text-white' : ''}`}>
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>
                      {msg.text}
                    </ReactMarkdown>
                  </div>
                  {msg.isStreaming && (
                    <span className="inline-block w-2 h-4 bg-blue-500 animate-pulse ml-1 align-middle"></span>
                  )}
                  {msg.groundingUrls && msg.groundingUrls.length > 0 && (
                    <div className="mt-4 pt-3 border-t border-gray-200 dark:border-gray-700">
                      <p className="text-xs font-semibold text-gray-500 mb-2">Sources:</p>
                      <div className="flex flex-wrap gap-2">
                        {msg.groundingUrls.map((url, idx) => (
                          <a key={idx} href={url.uri} target="_blank" rel="noopener noreferrer" className="text-xs bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 px-2 py-1 rounded-md text-blue-600 dark:text-blue-400 truncate max-w-[200px]">
                            {url.title || url.uri}
                          </a>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </motion.div>
            ))}
          </AnimatePresence>
          <div ref={messagesEndRef} />
        </div>
      </main>

      {/* Input Area */}
      <footer className="p-4 bg-white dark:bg-gray-800 border-t border-gray-200 dark:border-gray-700">
        <div className="max-w-3xl mx-auto relative flex items-end gap-2">
          <div className="flex-1 bg-gray-100 dark:bg-gray-700 rounded-3xl border border-transparent focus-within:border-blue-500 focus-within:bg-white dark:focus-within:bg-gray-800 transition-all overflow-hidden flex items-end">
            <button className="p-3 text-gray-500 hover:text-blue-600 transition-colors">
              <ImageIcon size={20} />
            </button>
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder="Message WALTER..."
              className="flex-1 max-h-32 min-h-[44px] py-3 px-2 bg-transparent resize-none outline-none text-sm sm:text-base"
              rows={1}
            />
            <button 
              onClick={() => setShowVoiceMode(true)}
              className="p-3 text-gray-500 hover:text-red-500 transition-colors"
              title="Voice Conversation"
            >
              <Mic size={20} />
            </button>
          </div>
          <button
            onClick={handleSend}
            disabled={!input.trim() || isLoading}
            className="w-12 h-12 flex-shrink-0 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed text-white rounded-full flex items-center justify-center transition-colors shadow-sm"
          >
            <Send size={20} className={input.trim() ? "translate-x-0.5" : ""} />
          </button>
        </div>
        <div className="text-center mt-2 text-xs text-gray-400">
          WALTER can make mistakes. Consider verifying important information.
        </div>
      </footer>
      
      {showVoiceMode && (
        <LiveVoiceMode onClose={() => setShowVoiceMode(false)} />
      )}
    </div>
  );
}
