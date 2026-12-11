import Groq from "groq-sdk";

console.log("Groq key loaded:", process.env.GROQ_API_KEY?.slice(0, 7));

export const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
export const ANSWER_MODEL = "openai/gpt-oss-120b";
export const FAST_MODEL = "openai/gpt-oss-20b";