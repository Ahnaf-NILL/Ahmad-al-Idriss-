import { GoogleGenAI, Type, ThinkingLevel, Modality, FunctionDeclaration } from "@google/genai";

export const googleAssistantDeclaration: FunctionDeclaration = {
  name: "queryGoogleAssistant",
  description: "Handoff the user's query to Google Assistant. Use this ONLY when the user asks to control smart home devices, set alarms/timers, create reminders, play music, or explicitly asks for Google Assistant.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      query: {
        type: Type.STRING,
        description: "The exact query or command to send to Google Assistant."
      }
    },
    required: ["query"]
  }
};

// Initialize the Gemini API client
// We create it dynamically to ensure it picks up the latest API key if the user changes it.
export const getGeminiClient = () => {
  return new GoogleGenAI({ apiKey: process.env.NEXT_PUBLIC_GEMINI_API_KEY });
};

export type ModelType = 
  | 'gemini-3-flash-preview' 
  | 'gemini-3.1-pro-preview' 
  | 'gemini-3.1-flash-lite-preview'
  | 'gemini-3.1-flash-live-preview'
  | 'gemini-3.1-flash-image-preview'
  | 'veo-3.1-lite-generate-preview'
  | 'gemini-2.5-flash-preview-tts';

export interface ChatMessage {
  id: string;
  role: 'user' | 'model' | 'system';
  name?: string;
  text: string;
  isStreaming?: boolean;
  imageUrls?: string[];
  videoUrls?: string[];
  audioUrl?: string;
  groundingUrls?: { uri: string; title: string }[];
}

export const generateChatResponse = async (
  messages: ChatMessage[],
  model: ModelType = 'gemini-3-flash-preview',
  options: {
    useSearch?: boolean;
    useMaps?: boolean;
    location?: { latitude: number; longitude: number };
    highThinking?: boolean;
    systemInstruction?: string;
  } = {}
) => {
  const ai = getGeminiClient();
  
  const contents = messages.filter(m => m.role !== 'system').map(m => ({
    role: m.role,
    parts: [{ text: m.text }] // Simplified for now, need to handle images/videos later
  }));

  const tools: any[] = [];
  if (options.useSearch) tools.push({ googleSearch: {} });
  if (options.useMaps) tools.push({ googleMaps: {} });

  const config: any = {};
  if (tools.length > 0) config.tools = tools;
  
  if (options.useMaps && options.location) {
    config.toolConfig = {
      retrievalConfig: {
        latLng: {
          latitude: options.location.latitude,
          longitude: options.location.longitude
        }
      }
    };
  }

  if (options.highThinking && model === 'gemini-3.1-pro-preview') {
    config.thinkingConfig = { thinkingLevel: ThinkingLevel.HIGH };
  }

  if (options.systemInstruction) {
    config.systemInstruction = options.systemInstruction;
  }

  try {
    const response = await ai.models.generateContentStream({
      model,
      contents,
      config: Object.keys(config).length > 0 ? config : undefined,
    });
    return response;
  } catch (error) {
    console.error("Error generating content:", error);
    throw error;
  }
};

export const callGoogleAssistant = async (query: string) => {
  const ai = getGeminiClient();
  
  const config: any = {
    systemInstruction: "You are Google Assistant. Provide a helpful, accurate, and concise response to the user's query.",
    tools: [{ googleSearch: {} }]
  };

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-3-flash-preview',
      contents: query,
      config
    });

    let groundingUrls: { uri: string; title: string }[] = [];
    if (response.candidates?.[0]?.groundingMetadata?.groundingChunks) {
      const chunks = response.candidates[0].groundingMetadata.groundingChunks;
      chunks.forEach((chunk: any) => {
        if (chunk.web?.uri && chunk.web?.title) {
          groundingUrls.push({ uri: chunk.web.uri, title: chunk.web.title });
        }
      });
    }

    return {
      text: response.text || "I couldn't find an answer.",
      groundingUrls: groundingUrls.length > 0 ? groundingUrls : undefined
    };
  } catch (error) {
    console.error("Error calling Google Assistant:", error);
    throw error;
  }
};
