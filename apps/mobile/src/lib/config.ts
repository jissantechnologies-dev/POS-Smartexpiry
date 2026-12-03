import { Platform } from "react-native";

/**
 * Where the SmartExpiry API lives. Set EXPO_PUBLIC_API_URL for a device on your network
 * (e.g. http://192.168.1.20:3000/api/v1) or the hosted demo. The Android emulator reaches
 * the host machine at 10.0.2.2.
 */
const fallback = Platform.OS === "android" ? "http://10.0.2.2:3000/api/v1" : "http://localhost:3000/api/v1";

export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? fallback).replace(/\/$/, "");
