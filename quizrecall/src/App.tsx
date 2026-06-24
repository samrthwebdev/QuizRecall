/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  Brain, 
  Plus, 
  LogOut, 
  CheckCircle2, 
  XCircle, 
  Loader2, 
  ChevronRight, 
  Trophy,
  Mail,
  History,
  BookOpen,
  Image as ImageIcon,
  Upload,
  Sparkles,
  Menu,
  X,
  Edit,
  User as UserIcon
} from 'lucide-react';
import { GoogleGenAI, Type } from "@google/genai";

import { initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInWithPopup, GoogleAuthProvider, signOut } from 'firebase/auth';
import { 
  getFirestore, 
  doc, 
  setDoc, 
  getDoc, 
  collection, 
  query, 
  where, 
  getDocs,
  Timestamp,
  getDocFromServer
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

// --- Firebase Initialization ---
const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth();
const googleProvider = new GoogleAuthProvider();

// --- Types ---
interface Question {
  question: string;
  options: string[];
  correctIndex: number;
}

interface QuizResult {
  topic: string;
  score: number;
  total: number;
  date: string;
}

interface ImageAnalysisResult {
  question: string;
  answer: string;
  explanation: string;
}

interface Flashcard {
  id: string;
  front: string;
  back: string;
  reviewTime?: number;
  easeFactor?: number;
  interval?: number;
}

interface SRSStats {
  new: number;
  review: number;
}

// --- AI Service ---
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

async function generateQuiz(topic: string, quantity: number): Promise<Question[]> {
  const response = await ai.models.generateContent({
    model: "gemini-3-flash-preview",
    contents: `Generate a quiz about "${topic}" with ${quantity} multiple-choice questions.`,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            question: { type: Type.STRING },
            options: { 
              type: Type.ARRAY, 
              items: { type: Type.STRING },
              description: "Exactly 4 options"
            },
            correctIndex: { 
              type: Type.INTEGER,
              description: "Index of the correct option (0-3)"
            },
          },
          required: ["question", "options", "correctIndex"],
        },
      },
    },
  });

  return JSON.parse(response.text);
}

async function generateFlashcards(topic: string): Promise<Flashcard[]> {
  const response = await ai.models.generateContent({
    model: "gemini-3-flash-preview",
    contents: `Extract the most important facts from the topic "${topic}" based strictly on NCERT textbooks. Create 10-15 line-by-line flashcards. Use a "cloze deletion" style (e.g., "The site of light reaction in chloroplast is _______").`,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            front: { type: Type.STRING },
            back: { type: Type.STRING },
          },
          required: ["front", "back"],
        },
      },
    },
  });

  return JSON.parse(response.text);
}

async function solveImageQuestion(base64Image: string, mimeType: string): Promise<ImageAnalysisResult> {
  const imagePart = {
    inlineData: {
      data: base64Image.split(',')[1],
      mimeType: mimeType,
    },
  };

  const response = await ai.models.generateContent({
    model: "gemini-3.1-pro-preview",
    contents: {
      parts: [
        imagePart,
        { text: "Analyze this image containing an educational question. Extract the question and provide the correct answer with a brief explanation. Format the response as JSON with keys: 'question', 'answer', 'explanation'." }
      ]
    },
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          question: { type: Type.STRING },
          answer: { type: Type.STRING },
          explanation: { type: Type.STRING },
        },
        required: ["question", "answer", "explanation"],
      },
    },
  });

  return JSON.parse(response.text);
}

async function generateFlashcardsFromImage(base64Image: string, mimeType: string): Promise<Flashcard[]> {
  const imagePart = {
    inlineData: {
      data: base64Image.split(',')[1],
      mimeType: mimeType,
    },
  };

  const response = await ai.models.generateContent({
    model: "gemini-3.1-pro-preview",
    contents: {
      parts: [
        imagePart,
        { text: "Analyze this image containing educational content (likely from an NCERT textbook). Extract the most important facts and create 10-15 line-by-line flashcards. Use a 'cloze deletion' style (e.g., 'The site of light reaction in chloroplast is _______'). Format the response as a JSON array of objects with 'front' and 'back' keys." }
      ]
    },
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            front: { type: Type.STRING },
            back: { type: Type.STRING },
          },
          required: ["front", "back"],
        },
      },
    },
  });

  return JSON.parse(response.text);
}

// --- Error Handling ---
enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  }
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData.map(provider => ({
        providerId: provider.providerId,
        displayName: provider.displayName,
        email: provider.email,
        photoUrl: provider.photoURL
      })) || []
    },
    operationType,
    path
  }
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// --- Components ---

export default function App() {
  const [view, setView] = useState<'auth' | 'dashboard' | 'quiz' | 'flashcards'>('auth');
  const [user, setUser] = useState<{ email: string; photoURL?: string | null } | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'quiz' | 'image'>('quiz');
  const [studyMode, setStudyMode] = useState<'quiz' | 'flashcard'>('quiz');
  const [authLoading, setAuthLoading] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  
  // Quiz State
  const [topic, setTopic] = useState('');
  const [quantity, setQuantity] = useState(5);
  const [loading, setLoading] = useState(false);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [selectedAnswers, setSelectedAnswers] = useState<number[]>([]);
  const [quizFinished, setQuizFinished] = useState(false);
  const [history, setHistory] = useState<QuizResult[]>([]);
  const [currentTip, setCurrentTip] = useState('');

  const NCERT_TIPS = [
    "Mitochondria are the site of aerobic respiration.",
    "Ribosomes are the protein factories of the cell.",
    "The functional unit of inheritance is the Gene.",
    "Xylem transports water and minerals in plants.",
    "Phloem transports organic food in plants.",
    "DNA replication occurs in the S-phase of the cell cycle.",
    "ATP is the energy currency of the cell.",
    "The process of photosynthesis occurs in chloroplasts."
  ];

  useEffect(() => {
    setCurrentTip(NCERT_TIPS[Math.floor(Math.random() * NCERT_TIPS.length)]);
  }, []);

  const xp = history.length * 100;
  const level = Math.floor(xp / 500) + 1;
  const xpInLevel = xp % 500;
  const dailyQuizzes = history.filter(h => h.date === new Date().toLocaleDateString()).length;
  const dailyGoal = 5;

  // Flashcard State
  const [flashcards, setFlashcards] = useState<Flashcard[]>([]);
  const [currentFlashcard, setCurrentFlashcard] = useState<Flashcard | null>(null);
  const [newCardsQueue, setNewCardsQueue] = useState<Flashcard[]>([]);
  const [reviewWaitlist, setReviewWaitlist] = useState<Flashcard[]>([]);
  const [isFlipped, setIsFlipped] = useState(false);
  const [newCardsCount, setNewCardsCount] = useState(0); // For interleaving logic

  // Firebase Auth Listener
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      if (user) {
        setUser({ 
          email: user.email || '', 
          photoURL: user.photoURL 
        });
        setView('dashboard');
        testConnection();
      } else {
        setUser(null);
        setView('auth');
      }
    });
    return () => unsubscribe();
  }, []);

  const testConnection = async () => {
    try {
      await getDocFromServer(doc(db, 'test', 'connection'));
    } catch (error) {
      if (error instanceof Error && error.message.includes('the client is offline')) {
        console.error("Please check your Firebase configuration.");
      }
    }
  };

  const handleLogin = async () => {
    if (authLoading) return;
    setAuthLoading(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error: any) {
      // Ignore cancellation errors as they are usually user-initiated or handled by the browser
      if (error.code !== 'auth/cancelled-popup-request' && error.code !== 'auth/popup-closed-by-user') {
        console.error("Login failed:", error);
        alert("Login failed: " + error.message);
      }
    } finally {
      setAuthLoading(false);
    }
  };

  const handleEmailLogin = (e: import('react').FormEvent) => {
    e.preventDefault();
    alert("Email login is currently in development. Please use 'Continue with Google' for now.");
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
    } catch (error) {
      console.error("Logout failed:", error);
    }
  };

  const saveFlashcardProgress = async (card: Flashcard) => {
    if (!auth.currentUser) return;
    const cardRef = doc(db, `users/${auth.currentUser.uid}/flashcards`, card.id);
    try {
      await setDoc(cardRef, {
        ...card,
        updatedAt: Timestamp.now()
      }, { merge: true });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `users/${auth.currentUser.uid}/flashcards/${card.id}`);
    }
  };

  // Image Solver State
  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  const [imageMimeType, setImageMimeType] = useState<string>('');
  const [analysisResult, setAnalysisResult] = useState<ImageAnalysisResult | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const openModal = (mode: 'quiz' | 'image') => {
    setModalMode(mode);
    setAnalysisResult(null);
    setSelectedImage(null);
    setTopic('');
    setIsModalOpen(true);
  };

  const handleFile = (file: File) => {
    if (file && file.type.startsWith('image/')) {
      setImageMimeType(file.type);
      const reader = new FileReader();
      reader.onloadend = () => {
        setSelectedImage(reader.result as string);
      };
      reader.readAsDataURL(file);
    }
  };

  const handleImageUpload = (e: import('react').ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleFile(file);
  };

  const handleDragOver = (e: import('react').DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: import('react').DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = (e: import('react').DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    
    const file = e.dataTransfer.files?.[0];
    if (file) handleFile(file);
  };

  const handleSolveImage = async () => {
    if (!selectedImage) return;
    setLoading(true);
    try {
      if (studyMode === 'flashcard') {
        const cards = await generateFlashcardsFromImage(selectedImage, imageMimeType);
        const cardsWithIds = cards.map(c => ({ ...c, id: Math.random().toString(36).substring(7) }));
        setNewCardsQueue(cardsWithIds);
        setReviewWaitlist([]);
        setNewCardsCount(0);
        
        const [first, ...rest] = cardsWithIds;
        setCurrentFlashcard(first);
        setNewCardsQueue(rest);
        setNewCardsCount(1);
        
        setView('flashcards');
        setIsModalOpen(false);
      } else {
        const result = await solveImageQuestion(selectedImage, imageMimeType);
        setAnalysisResult(result);
      }
    } catch (error) {
      console.error("Failed to solve image:", error);
      alert("AI failed to analyze the image. Please ensure the text is clear.");
    } finally {
      setLoading(false);
    }
  };

  const handleSRSReview = async (rating: 'hard' | 'medium' | 'easy' | 'super-easy') => {
    if (!currentFlashcard) return;

    let delay = 0;
    switch (rating) {
      case 'hard': delay = 30 * 1000; break; // 30s
      case 'medium': delay = 60 * 1000; break; // 1m
      case 'easy': delay = 10 * 60 * 1000; break; // 10m
      case 'super-easy': delay = 24 * 60 * 60 * 1000; break; // 24h
    }

    const updatedCard = {
      ...currentFlashcard,
      reviewTime: Date.now() + delay,
    };

    await saveFlashcardProgress(updatedCard);
    
    // Move to review waitlist
    setReviewWaitlist(prev => [...prev, updatedCard]);
    pickNextCard();
  };

  const pickNextCard = () => {
    setIsFlipped(false);
    
    // Interleaving logic: Every 3 new cards, prioritize a review card if available
    const shouldCheckReview = newCardsCount >= 2;
    const readyReviewCards = reviewWaitlist.filter(c => (c.reviewTime || 0) <= Date.now());

    if ((shouldCheckReview || newCardsQueue.length === 0) && readyReviewCards.length > 0) {
      const randomIndex = Math.floor(Math.random() * readyReviewCards.length);
      const picked = readyReviewCards[randomIndex];
      setCurrentFlashcard(picked);
      setReviewWaitlist(prev => prev.filter(c => c.id !== picked.id));
      setNewCardsCount(0);
    } else if (newCardsQueue.length > 0) {
      const [picked, ...remaining] = newCardsQueue;
      setCurrentFlashcard(picked);
      setNewCardsQueue(remaining);
      setNewCardsCount(prev => prev + 1);
    } else if (reviewWaitlist.length > 0) {
      // If no cards are ready, wait or show "all caught up"
      setCurrentFlashcard(null);
    } else {
      setView('dashboard');
    }
  };

  const handleStartQuiz = async () => {
    if (!topic) return;
    setLoading(true);
    try {
      if (studyMode === 'flashcard') {
        const cards = await generateFlashcards(topic);
        const cardsWithIds = cards.map(c => ({ ...c, id: Math.random().toString(36).substring(7) }));
        setNewCardsQueue(cardsWithIds);
        setReviewWaitlist([]);
        setNewCardsCount(0);
        
        // Pick first card
        const [first, ...rest] = cardsWithIds;
        setCurrentFlashcard(first);
        setNewCardsQueue(rest);
        setNewCardsCount(1);
        
        setView('flashcards');
      } else {
        const generatedQuestions = await generateQuiz(topic, quantity);
        setQuestions(generatedQuestions);
        setSelectedAnswers(new Array(generatedQuestions.length).fill(-1));
        setCurrentQuestionIndex(0);
        setQuizFinished(false);
        setView('quiz');
      }
      setIsModalOpen(false);
    } catch (error) {
      console.error("Failed to generate content:", error);
      alert("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const handleSelectOption = (optionIndex: number) => {
    const newAnswers = [...selectedAnswers];
    newAnswers[currentQuestionIndex] = optionIndex;
    setSelectedAnswers(newAnswers);
  };

  const handleSubmitQuiz = () => {
    const score = selectedAnswers.reduce((acc, curr, idx) => {
      return curr === questions[idx].correctIndex ? acc + 1 : acc;
    }, 0);
    
    const result: QuizResult = {
      topic,
      score,
      total: questions.length,
      date: new Date().toLocaleDateString()
    };
    
    setHistory([result, ...history]);
    setQuizFinished(true);
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#1E293B] font-sans selection:bg-indigo-100">
      <AnimatePresence mode="wait">
        {view === 'auth' && (
          <motion.div 
            key="auth"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-white/80 backdrop-blur-sm p-4"
          >
            <motion.div 
              initial={{ scale: 0.9, opacity: 0, y: 20 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              className="w-full max-w-md bg-white rounded-3xl shadow-2xl shadow-indigo-100 p-8 border border-slate-100"
            >
              <div className="flex flex-col items-center mb-8">
                <div className="w-16 h-16 bg-indigo-600 rounded-2xl flex items-center justify-center mb-4 shadow-lg shadow-indigo-200">
                  <Brain className="text-white w-8 h-8" />
                </div>
                <h1 className="text-3xl font-bold tracking-tight text-slate-900">QuizRecall</h1>
                <p className="text-slate-500 mt-2 text-center">Master any subject through AI-powered active recall.</p>
              </div>

              <div className="space-y-4">
                  <button 
                    onClick={handleLogin}
                    disabled={authLoading}
                    className="w-full flex items-center justify-center gap-3 py-3.5 px-4 bg-white border border-slate-200 rounded-xl font-medium hover:bg-slate-50 transition-colors shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {authLoading ? (
                      <Loader2 className="w-5 h-5 animate-spin text-indigo-600" />
                    ) : (
                      <img src="https://www.google.com/favicon.ico" alt="Google" className="w-5 h-5" referrerPolicy="no-referrer" />
                    )}
                    {authLoading ? 'Connecting...' : 'Continue with Google'}
                  </button>
                  <div className="relative flex items-center py-2">
                    <div className="flex-grow border-t border-slate-200"></div>
                    <span className="flex-shrink mx-4 text-slate-400 text-sm font-medium">or</span>
                    <div className="flex-grow border-t border-slate-200"></div>
                  </div>
                  <form onSubmit={handleEmailLogin} className="space-y-4">
                  <div>
                    <label className="block text-sm font-semibold text-slate-700 mb-1.5 ml-1">Email Address</label>
                    <div className="relative">
                      <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 w-5 h-5" />
                      <input 
                        type="email" 
                        placeholder="name@company.com"
                        className="w-full pl-11 pr-4 py-3 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition-all"
                        required
                        disabled={authLoading}
                      />
                    </div>
                  </div>
                  <button 
                    type="submit"
                    disabled={authLoading}
                    className="w-full py-3.5 px-4 bg-indigo-600 text-white rounded-xl font-semibold hover:bg-indigo-700 transition-all shadow-lg shadow-indigo-200 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Get Started
                  </button>
                </form>
              </div>
            </motion.div>
          </motion.div>
        )}

        {view === 'dashboard' && (
          <motion.div 
            key="dashboard"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="relative min-h-screen mesh-gradient"
          >
            <div className="absolute inset-0 dot-grid opacity-30 pointer-events-none" />
            
            <div className="relative z-10 max-w-6xl mx-auto px-6 py-12">
              {/* Header */}
              <header className="flex justify-between items-center mb-8">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-indigo-600 rounded-xl flex items-center justify-center shadow-md">
                    <Brain className="text-white w-6 h-6" />
                  </div>
                  <span className="text-xl font-bold tracking-tight text-slate-900">QuizRecall</span>
                </div>
                <button 
                  onClick={() => setIsMenuOpen(true)}
                  className="relative w-10 h-10 rounded-full overflow-hidden border-2 border-white shadow-sm hover:border-indigo-100 transition-all"
                >
                  {user?.photoURL ? (
                    <img 
                      src={user.photoURL} 
                      alt="Profile" 
                      className="w-full h-full object-cover"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <div className="w-full h-full bg-slate-200 flex items-center justify-center">
                      <UserIcon className="w-5 h-5 text-slate-400" />
                    </div>
                  )}
                </button>
              </header>

              {/* Sidebar Menu */}
              <AnimatePresence>
                {isMenuOpen && (
                  <>
                    <motion.div 
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      onClick={() => setIsMenuOpen(false)}
                      className="fixed inset-0 z-[70] bg-slate-900/20 backdrop-blur-sm"
                    />
                    <motion.div 
                      initial={{ x: '100%' }}
                      animate={{ x: 0 }}
                      exit={{ x: '100%' }}
                      transition={{ type: 'spring', damping: 25, stiffness: 200 }}
                      className="fixed top-0 right-0 bottom-0 w-full max-w-xs bg-white z-[80] shadow-2xl flex flex-col"
                    >
                      <div className="p-8 border-b border-slate-100 relative">
                        <button 
                          onClick={() => setIsMenuOpen(false)}
                          className="absolute top-4 right-4 p-2 hover:bg-slate-100 rounded-lg transition-colors"
                        >
                          <X className="w-5 h-5 text-slate-400" />
                        </button>

                        <div className="flex flex-col items-center text-center">
                          <div className="relative mb-4">
                            <div className="w-20 h-20 rounded-full overflow-hidden border-4 border-slate-50 shadow-sm">
                              {user?.photoURL ? (
                                <img 
                                  src={user.photoURL} 
                                  alt="Profile" 
                                  className="w-full h-full object-cover"
                                  referrerPolicy="no-referrer"
                                />
                              ) : (
                                <div className="w-full h-full bg-slate-200 flex items-center justify-center">
                                  <UserIcon className="w-8 h-8 text-slate-400" />
                                </div>
                              )}
                            </div>
                            <button 
                              onClick={() => alert('Profile editing coming in next alpha build!')}
                              className="absolute bottom-0 right-0 p-1.5 bg-white rounded-full shadow-md border border-slate-100 text-slate-400 hover:text-indigo-600 transition-colors"
                            >
                              <Edit className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          
                          <span className="text-sm font-bold text-slate-900 truncate w-full px-4 mb-1">{user?.email}</span>
                          <span className="inline-flex items-center px-3 py-1 rounded-full text-[10px] font-bold bg-slate-100 text-slate-500">
                            Free Plan
                          </span>
                        </div>
                      </div>

                      <div className="flex-1 overflow-y-auto p-6">
                        <div className="flex items-center gap-2 mb-6 ml-2">
                          <History className="text-slate-400 w-5 h-5" />
                          <h3 className="font-bold text-slate-900">Recent Activity</h3>
                        </div>
                        <div className="space-y-3 px-2">
                          {history.length === 0 ? (
                            <div className="py-12 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200">
                              <p className="text-slate-400 text-sm">No recent activity</p>
                            </div>
                          ) : (
                            history.map((item, idx) => (
                              <div key={idx} className="p-4 bg-slate-50 rounded-2xl border border-slate-100 hover:bg-white hover:shadow-sm transition-all group">
                                <div className="flex justify-between items-start mb-1">
                                  <h4 className="font-bold text-slate-800 truncate pr-2 text-sm group-hover:text-indigo-600 transition-colors">{item.topic}</h4>
                                  <span className="text-[10px] font-bold text-indigo-600 bg-indigo-50 px-1.5 py-0.5 rounded-md">
                                    {item.score}/{item.total}
                                  </span>
                                </div>
                                <p className="text-[10px] text-slate-400 font-medium">{item.date}</p>
                              </div>
                            ))
                          )}
                        </div>
                      </div>

                      <div className="p-6 border-t border-slate-100">
                        <button 
                          onClick={handleLogout}
                          className="w-full flex items-center justify-center gap-2 py-3.5 bg-slate-50 text-slate-600 rounded-xl font-bold hover:bg-rose-50 hover:text-rose-600 transition-all"
                        >
                          <LogOut className="w-4 h-4" />
                          Logout
                        </button>
                      </div>
                    </motion.div>
                  </>
                )}
              </AnimatePresence>

              {/* Main Content */}
              <div className="space-y-8">
                {/* Stats & XP Bar */}
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-4">
                      <div className="px-4 py-2 glass-card rounded-2xl flex items-center gap-2">
                        <Sparkles className="w-4 h-4 text-indigo-500" />
                        <span className="text-sm font-bold text-slate-700">Daily Goal: {dailyQuizzes}/{dailyGoal}</span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="flex items-center gap-2 px-3 py-1.5 glass-card rounded-full">
                        <Trophy className="w-3.5 h-3.5 text-amber-500" />
                        <span className="text-[11px] font-bold text-slate-600">
                          Avg: {history.length > 0 
                            ? Math.round((history.reduce((a, b) => a + (b.score / b.total), 0) / history.length) * 100) 
                            : 0}%
                        </span>
                      </div>
                      <div className="flex items-center gap-2 px-3 py-1.5 glass-card rounded-full">
                        <BookOpen className="w-3.5 h-3.5 text-emerald-500" />
                        <span className="text-[11px] font-bold text-slate-600">
                          Quizzes: {history.length}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="glass-card p-4 rounded-2xl">
                    <div className="flex justify-between items-center mb-2">
                      <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Level {level} - NEET Aspirant</span>
                      <span className="text-xs font-bold text-indigo-600">{xpInLevel}/500 XP</span>
                    </div>
                    <div className="w-full h-2 bg-slate-200/50 rounded-full overflow-hidden">
                      <motion.div 
                        initial={{ width: 0 }}
                        animate={{ width: `${(xpInLevel / 500) * 100}%` }}
                        className="h-full bg-gradient-to-r from-indigo-500 to-purple-500 shadow-[0_0_10px_rgba(99,102,241,0.5)]"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                  {/* Quiz Card */}
                  <motion.div 
                    whileHover={{ scale: 1.02, rotateY: 2, rotateX: 2 }}
                    className="glass-card p-8 rounded-[2.5rem] relative overflow-hidden flex flex-col justify-between group"
                  >
                    <div className="absolute inset-0 bg-gradient-to-br from-indigo-500/5 to-transparent opacity-0 group-hover:opacity-100 transition-opacity" />
                    <div className="relative z-10">
                      <div className="w-12 h-12 bg-indigo-50 rounded-2xl flex items-center justify-center mb-4 shadow-sm">
                        <Brain className="text-indigo-600 w-6 h-6" />
                      </div>
                      <h2 className="text-2xl font-bold text-slate-900 mb-2">Generate Quiz</h2>
                      <p className="text-slate-500 mb-6 text-sm">Create custom MCQs on any topic using AI.</p>
                      <button 
                        onClick={() => openModal('quiz')}
                        className="flex items-center gap-2 px-6 py-3 bg-indigo-600 text-white rounded-xl font-semibold hover:bg-indigo-700 transition-all shadow-lg shadow-indigo-200 group w-full justify-center animate-pulse"
                      >
                        <Plus className="w-5 h-5 group-hover:rotate-90 transition-transform duration-300" />
                        New Quiz
                      </button>
                    </div>
                  </motion.div>

                  {/* Image Solver Card */}
                  <motion.div 
                    whileHover={{ scale: 1.02, rotateY: -2, rotateX: 2 }}
                    className="glass-card p-8 rounded-[2.5rem] relative overflow-hidden flex flex-col justify-between group"
                  >
                    <div className="absolute inset-0 bg-gradient-to-br from-emerald-500/5 to-transparent opacity-0 group-hover:opacity-100 transition-opacity" />
                    <div className="relative z-10">
                      <div className="w-12 h-12 bg-emerald-50 rounded-2xl flex items-center justify-center mb-4 shadow-sm">
                        <ImageIcon className="text-emerald-600 w-6 h-6" />
                      </div>
                      <h2 className="text-2xl font-bold text-slate-900 mb-2">Solve from Image</h2>
                      <p className="text-slate-500 mb-6 text-sm">Upload a photo of a question to get an instant solution.</p>
                      <button 
                        onClick={() => openModal('image')}
                        className="flex items-center gap-2 px-6 py-3 bg-emerald-600 text-white rounded-xl font-semibold hover:bg-emerald-700 transition-all shadow-lg shadow-emerald-200 group w-full justify-center"
                      >
                        <Upload className="w-5 h-5 group-hover:-translate-y-1 transition-transform" />
                        Upload Photo
                      </button>
                    </div>
                  </motion.div>
                </div>

                {/* Quick Tip & Empty State */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
                  <div className="md:col-span-1 glass-card p-6 rounded-3xl flex flex-col justify-center">
                    <div className="flex items-center gap-2 mb-3">
                      <Sparkles className="w-4 h-4 text-amber-500" />
                      <span className="text-xs font-bold text-slate-400 uppercase tracking-widest">NCERT Quick Tip</span>
                    </div>
                    <p className="text-sm font-medium text-slate-700 italic">"{currentTip}"</p>
                  </div>
                  
                  <div className="md:col-span-2 glass-card p-8 rounded-3xl flex flex-col items-center justify-center text-center min-h-[200px]">
                    {history.length === 0 ? (
                      <>
                        <div className="w-24 h-24 mb-4 opacity-50">
                          <svg viewBox="0 0 24 24" fill="none" className="w-full h-full text-indigo-400" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm0 18a8 8 0 1 1 8-8 8 8 0 0 1-8 8z"/>
                            <path d="M12 6v6l4 2"/>
                          </svg>
                        </div>
                        <h3 className="text-lg font-bold text-slate-800 mb-1">Your Journey Begins Here</h3>
                        <p className="text-sm text-slate-500">Take your first quiz to start gaining XP and leveling up!</p>
                      </>
                    ) : (
                      <div className="w-full">
                        <div className="flex items-center justify-between mb-4">
                          <h3 className="font-bold text-slate-800">Your Progress</h3>
                          <span className="text-xs font-bold text-indigo-600">Keep it up!</span>
                        </div>
                        <div className="grid grid-cols-4 gap-2">
                          {[...Array(4)].map((_, i) => (
                            <div key={i} className={`h-1.5 rounded-full ${i < dailyQuizzes ? 'bg-indigo-500' : 'bg-slate-200'}`} />
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
        )}

        {view === 'quiz' && (
          <motion.div 
            key="quiz"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="max-w-3xl mx-auto px-6 py-12"
          >
            <div className="mb-8 flex items-center justify-between">
              <button 
                onClick={() => setView('dashboard')}
                className="text-sm font-semibold text-slate-500 hover:text-slate-900 flex items-center gap-1 transition-colors"
              >
                Cancel Quiz
              </button>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-slate-400">Question {currentQuestionIndex + 1} of {questions.length}</span>
              </div>
            </div>

            {/* Progress Bar */}
            <div className="w-full h-2 bg-slate-100 rounded-full mb-12 overflow-hidden">
              <motion.div 
                initial={{ width: 0 }}
                animate={{ width: `${((currentQuestionIndex + 1) / questions.length) * 100}%` }}
                className="h-full bg-indigo-600"
              />
            </div>

            {!quizFinished ? (
              <div className="space-y-8">
                <motion.div 
                  key={currentQuestionIndex}
                  initial={{ x: 20, opacity: 0 }}
                  animate={{ x: 0, opacity: 1 }}
                  className="space-y-6"
                >
                  <h2 className="text-2xl font-bold text-slate-900 leading-tight">
                    {questions[currentQuestionIndex].question}
                  </h2>
                  <div className="grid grid-cols-1 gap-4">
                    {questions[currentQuestionIndex].options.map((option, idx) => (
                      <button
                        key={idx}
                        onClick={() => handleSelectOption(idx)}
                        className={`group flex items-center justify-between p-5 rounded-2xl border-2 transition-all text-left ${
                          selectedAnswers[currentQuestionIndex] === idx
                            ? 'border-indigo-600 bg-indigo-50/50 shadow-md'
                            : 'border-slate-100 bg-white hover:border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        <span className={`font-medium ${selectedAnswers[currentQuestionIndex] === idx ? 'text-indigo-900' : 'text-slate-700'}`}>
                          {option}
                        </span>
                        <div className={`w-6 h-6 rounded-full border-2 flex items-center justify-center transition-colors ${
                          selectedAnswers[currentQuestionIndex] === idx
                            ? 'border-indigo-600 bg-indigo-600'
                            : 'border-slate-200'
                        }`}>
                          {selectedAnswers[currentQuestionIndex] === idx && <div className="w-2 h-2 bg-white rounded-full" />}
                        </div>
                      </button>
                    ))}
                  </div>
                </motion.div>

                <div className="flex justify-between items-center pt-8">
                  <button
                    disabled={currentQuestionIndex === 0}
                    onClick={() => setCurrentQuestionIndex(prev => prev - 1)}
                    className="px-6 py-3 font-semibold text-slate-500 hover:text-slate-900 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                  >
                    Previous
                  </button>
                  {currentQuestionIndex === questions.length - 1 ? (
                    <button
                      disabled={selectedAnswers.includes(-1)}
                      onClick={handleSubmitQuiz}
                      className="px-8 py-3.5 bg-indigo-600 text-white rounded-2xl font-bold hover:bg-indigo-700 transition-all shadow-lg shadow-indigo-200 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Finish Quiz
                    </button>
                  ) : (
                    <button
                      onClick={() => setCurrentQuestionIndex(prev => prev + 1)}
                      className="px-8 py-3.5 bg-slate-900 text-white rounded-2xl font-bold hover:bg-slate-800 transition-all flex items-center gap-2 group"
                    >
                      Next Question
                      <ChevronRight className="w-5 h-5 group-hover:translate-x-1 transition-transform" />
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <motion.div 
                initial={{ scale: 0.9, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                className="text-center space-y-8 py-12"
              >
                <div className="w-24 h-24 bg-indigo-100 rounded-3xl flex items-center justify-center mx-auto mb-6">
                  <Trophy className="text-indigo-600 w-12 h-12" />
                </div>
                <div>
                  <h2 className="text-4xl font-black text-slate-900 mb-2">Quiz Complete!</h2>
                  <p className="text-slate-500 text-lg">You've finished the active recall session for <span className="font-bold text-slate-900">{topic}</span>.</p>
                </div>
                
                <div className="bg-white p-8 rounded-3xl border border-slate-100 shadow-xl shadow-indigo-50 max-w-sm mx-auto">
                  <p className="text-slate-400 font-bold uppercase tracking-widest text-xs mb-2">Your Score</p>
                  <div className="text-6xl font-black text-indigo-600">
                    {selectedAnswers.reduce((acc, curr, idx) => curr === questions[idx].correctIndex ? acc + 1 : acc, 0)}
                    <span className="text-slate-200 text-4xl"> / </span>
                    <span className="text-slate-400 text-4xl">{questions.length}</span>
                  </div>
                </div>

                <div className="space-y-4 pt-8">
                  <h3 className="font-bold text-slate-900">Review Answers</h3>
                  <div className="space-y-4 text-left">
                    {questions.map((q, idx) => (
                      <div key={idx} className="p-5 bg-white rounded-2xl border border-slate-100 shadow-sm space-y-3">
                        <div className="flex items-start gap-3">
                          {selectedAnswers[idx] === q.correctIndex ? (
                            <CheckCircle2 className="text-emerald-500 w-5 h-5 mt-1 flex-shrink-0" />
                          ) : (
                            <XCircle className="text-rose-500 w-5 h-5 mt-1 flex-shrink-0" />
                          )}
                          <p className="font-bold text-slate-800">{q.question}</p>
                        </div>
                        <div className="pl-8 space-y-1">
                          <p className="text-sm text-slate-500">
                            Your answer: <span className={selectedAnswers[idx] === q.correctIndex ? 'text-emerald-600 font-semibold' : 'text-rose-600 font-semibold'}>
                              {q.options[selectedAnswers[idx]]}
                            </span>
                          </p>
                          {selectedAnswers[idx] !== q.correctIndex && (
                            <p className="text-sm text-slate-500">
                              Correct answer: <span className="text-emerald-600 font-semibold">{q.options[q.correctIndex]}</span>
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <button
                  onClick={() => setView('dashboard')}
                  className="w-full max-w-sm py-4 bg-slate-900 text-white rounded-2xl font-bold hover:bg-slate-800 transition-all shadow-lg"
                >
                  Back to Dashboard
                </button>
              </motion.div>
            )}
          </motion.div>
        )}
        {view === 'flashcards' && (
          <motion.div 
            key="flashcards"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="max-w-2xl mx-auto px-6 py-12"
          >
            <div className="mb-8 flex items-center justify-between">
              <button 
                onClick={() => setView('dashboard')}
                className="text-sm font-semibold text-slate-500 hover:text-slate-900 flex items-center gap-1 transition-colors"
              >
                Exit Session
              </button>
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2 px-3 py-1 bg-blue-50 text-blue-600 rounded-full text-xs font-bold">
                  <span>New: {newCardsQueue.length}</span>
                </div>
                <div className="flex items-center gap-2 px-3 py-1 bg-amber-50 text-amber-600 rounded-full text-xs font-bold">
                  <span>Review: {reviewWaitlist.length}</span>
                </div>
              </div>
            </div>

            {currentFlashcard ? (
              <div className="space-y-12">
                <div 
                  className="group perspective-1000 w-full h-80 cursor-pointer"
                  onClick={() => setIsFlipped(!isFlipped)}
                >
                  <motion.div 
                    className={`relative w-full h-full transition-all duration-500 preserve-3d ${isFlipped ? 'rotate-y-180' : ''}`}
                  >
                    {/* Front */}
                    <div className="absolute inset-0 w-full h-full backface-hidden bg-white rounded-[2.5rem] border border-slate-100 shadow-xl shadow-indigo-50 flex flex-col items-center justify-center p-10 text-center">
                      <p className="text-xs font-bold text-indigo-500 uppercase tracking-[0.2em] mb-6">Question</p>
                      <h2 className="text-2xl font-bold text-slate-900 leading-relaxed">
                        {currentFlashcard.front}
                      </h2>
                      <p className="mt-8 text-slate-400 text-sm font-medium flex items-center gap-2">
                        <Sparkles className="w-4 h-4" />
                        Click to flip
                      </p>
                    </div>

                    {/* Back */}
                    <div className="absolute inset-0 w-full h-full backface-hidden bg-indigo-600 rounded-[2.5rem] shadow-xl shadow-indigo-200 flex flex-col items-center justify-center p-10 text-center rotate-y-180">
                      <p className="text-xs font-bold text-indigo-200 uppercase tracking-[0.2em] mb-6">Answer</p>
                      <h2 className="text-3xl font-black text-white leading-tight">
                        {currentFlashcard.back}
                      </h2>
                      <p className="mt-8 text-indigo-200/60 text-sm font-medium">
                        Rate your recall below
                      </p>
                    </div>
                  </motion.div>
                </div>

                <AnimatePresence>
                  {isFlipped && (
                    <motion.div 
                      initial={{ opacity: 0, y: 20 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="grid grid-cols-2 sm:grid-cols-4 gap-3"
                    >
                      <button 
                        onClick={() => handleSRSReview('hard')}
                        className="flex flex-col items-center gap-1 p-4 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-2xl transition-all border border-rose-100 group"
                      >
                        <span className="font-bold">Hard</span>
                        <span className="text-[10px] font-medium opacity-60">30s</span>
                      </button>
                      <button 
                        onClick={() => handleSRSReview('medium')}
                        className="flex flex-col items-center gap-1 p-4 bg-amber-50 hover:bg-amber-100 text-amber-700 rounded-2xl transition-all border border-amber-100 group"
                      >
                        <span className="font-bold">Medium</span>
                        <span className="text-[10px] font-medium opacity-60">1m</span>
                      </button>
                      <button 
                        onClick={() => handleSRSReview('easy')}
                        className="flex flex-col items-center gap-1 p-4 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded-2xl transition-all border border-emerald-100 group"
                      >
                        <span className="font-bold">Easy</span>
                        <span className="text-[10px] font-medium opacity-60">10m</span>
                      </button>
                      <button 
                        onClick={() => handleSRSReview('super-easy')}
                        className="flex flex-col items-center gap-1 p-4 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-2xl transition-all border border-indigo-100 group"
                      >
                        <span className="font-bold">Super Easy</span>
                        <span className="text-[10px] font-medium opacity-60">24h</span>
                      </button>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            ) : (
              <div className="text-center py-20 bg-white rounded-[2.5rem] border border-slate-100 shadow-sm">
                <div className="w-20 h-20 bg-emerald-50 rounded-3xl flex items-center justify-center mx-auto mb-6">
                  <CheckCircle2 className="text-emerald-500 w-10 h-10" />
                </div>
                <h2 className="text-2xl font-bold text-slate-900 mb-2">All Caught Up!</h2>
                <p className="text-slate-500 mb-8 px-8">No cards are ready for review right now. Come back later or start a new topic!</p>
                <button 
                  onClick={() => setView('dashboard')}
                  className="px-8 py-3 bg-slate-900 text-white rounded-xl font-bold hover:bg-slate-800 transition-all"
                >
                  Back to Dashboard
                </button>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modal Overlay */}
      <AnimatePresence>
        {isModalOpen && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm"
          >
            <motion.div 
              initial={{ scale: 0.95, opacity: 0, y: 20 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 20 }}
              className="w-full max-w-lg bg-white rounded-3xl shadow-2xl p-8 border border-slate-100 max-h-[90vh] overflow-y-auto"
            >
              <div className="flex justify-between items-center mb-6">
                <h3 className="text-2xl font-bold text-slate-900">
                  {modalMode === 'quiz' ? 'Generate Quiz' : 'Solve from Image'}
                </h3>
                <button onClick={() => setIsModalOpen(false)} className="p-2 hover:bg-slate-100 rounded-xl transition-colors">
                  <XCircle className="text-slate-400 w-6 h-6" />
                </button>
              </div>

              {/* Study Mode Toggle */}
              <div className="flex p-1 bg-slate-100 rounded-2xl mb-8">
                <button 
                  onClick={() => setStudyMode('quiz')}
                  className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl font-bold text-sm transition-all ${
                    studyMode === 'quiz' 
                      ? 'bg-white text-indigo-600 shadow-sm' 
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  <Brain className="w-4 h-4" />
                  Quiz Mode
                </button>
                <button 
                  onClick={() => setStudyMode('flashcard')}
                  className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl font-bold text-sm transition-all ${
                    studyMode === 'flashcard' 
                      ? 'bg-white text-indigo-600 shadow-sm' 
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  <Sparkles className="w-4 h-4" />
                  Flashcard Mode
                </button>
              </div>

              {modalMode === 'quiz' ? (
                <div className="space-y-6">
                  <div>
                    <label className="block text-sm font-bold text-slate-700 mb-2 ml-1">Topic or Subject</label>
                    <input 
                      type="text" 
                      value={topic}
                      onChange={(e) => setTopic(e.target.value)}
                      placeholder="e.g. Photosynthesis, Quantum Physics"
                      className="w-full px-4 py-3.5 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-indigo-500 outline-none transition-all font-medium"
                    />
                  </div>

                  {studyMode === 'quiz' && (
                    <div>
                      <label className="block text-sm font-bold text-slate-700 mb-2 ml-1">Number of Questions</label>
                      <div className="flex items-center gap-4">
                        <input 
                          type="range" 
                          min="3" 
                          max="15" 
                          value={quantity}
                          onChange={(e) => setQuantity(parseInt(e.target.value))}
                          className="flex-grow h-2 bg-slate-100 rounded-lg appearance-none cursor-pointer accent-indigo-600"
                        />
                        <span className="w-12 text-center font-bold text-indigo-600 bg-indigo-50 py-2 rounded-xl">{quantity}</span>
                      </div>
                    </div>
                  )}

                  <div className="pt-4">
                    <button 
                      onClick={handleStartQuiz}
                      disabled={!topic || loading}
                      className="w-full py-4 bg-indigo-600 text-white rounded-2xl font-bold hover:bg-indigo-700 transition-all shadow-lg shadow-indigo-200 flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {loading ? (
                        <>
                          <Loader2 className="w-5 h-5 animate-spin" />
                          Generating...
                        </>
                      ) : (
                        <>
                          <Plus className="w-5 h-5" />
                          Start Quiz
                        </>
                      )}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-6">
                  {!analysisResult ? (
                    <>
                      <div 
                        onClick={() => fileInputRef.current?.click()}
                        onDragOver={handleDragOver}
                        onDragLeave={handleDragLeave}
                        onDrop={handleDrop}
                        className={`border-2 border-dashed rounded-3xl p-8 flex flex-col items-center justify-center gap-4 transition-all cursor-pointer group ${
                          isDragging 
                            ? 'border-emerald-500 bg-emerald-50 scale-[1.02]' 
                            : 'border-slate-200 bg-slate-50/50 hover:border-emerald-500 hover:bg-emerald-50/30'
                        }`}
                      >
                        <input 
                          type="file" 
                          ref={fileInputRef}
                          onChange={handleImageUpload}
                          accept="image/*"
                          className="hidden"
                        />
                        {selectedImage ? (
                          <div className="relative w-full aspect-video rounded-2xl overflow-hidden shadow-md">
                            <img src={selectedImage} alt="Preview" className="w-full h-full object-cover" />
                            <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                              <p className="text-white font-bold text-sm">Change Image</p>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className={`w-16 h-16 rounded-2xl flex items-center justify-center transition-all ${
                              isDragging ? 'bg-emerald-100 scale-110' : 'bg-emerald-50 group-hover:scale-110'
                            }`}>
                              <Upload className={`w-8 h-8 ${isDragging ? 'text-emerald-700' : 'text-emerald-600'}`} />
                            </div>
                            <div className="text-center">
                              <p className="font-bold text-slate-900">
                                {isDragging ? 'Drop to upload' : 'Click or drag to upload photo'}
                              </p>
                              <p className="text-slate-400 text-xs mt-1">Supports JPG, PNG, JPEG</p>
                            </div>
                          </>
                        )}
                      </div>

                      <button 
                        onClick={handleSolveImage}
                        disabled={!selectedImage || loading}
                        className="w-full py-4 bg-emerald-600 text-white rounded-2xl font-bold hover:bg-emerald-700 transition-all shadow-lg shadow-emerald-200 flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {loading ? (
                          <>
                            <Loader2 className="w-5 h-5 animate-spin" />
                            Analyzing Image...
                          </>
                        ) : (
                          <>
                            <Sparkles className="w-5 h-5" />
                            Solve Image
                          </>
                        )}
                      </button>
                    </>
                  ) : (
                    <motion.div 
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="space-y-6"
                    >
                      <div className="p-5 bg-slate-50 rounded-2xl border border-slate-100">
                        <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-2">Extracted Question</p>
                        <p className="font-bold text-slate-900 leading-relaxed">{analysisResult.question}</p>
                      </div>

                      <div className="p-5 bg-emerald-50 rounded-2xl border border-emerald-100">
                        <p className="text-xs font-bold text-emerald-600 uppercase tracking-widest mb-2">AI Solution</p>
                        <p className="text-emerald-900 font-black text-xl mb-3">{analysisResult.answer}</p>
                        <div className="h-px bg-emerald-200 mb-3"></div>
                        <p className="text-emerald-800 text-sm leading-relaxed">{analysisResult.explanation}</p>
                      </div>

                      <button 
                        onClick={() => setAnalysisResult(null)}
                        className="w-full py-3 bg-white border border-slate-200 text-slate-600 rounded-xl font-bold hover:bg-slate-50 transition-all"
                      >
                        Solve Another
                      </button>
                    </motion.div>
                  )}
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
