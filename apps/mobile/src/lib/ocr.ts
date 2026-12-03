import { NativeModules, Platform } from "react-native";

/**
 * Decision 6: pack dates are read on the device with Google ML Kit, so photos never leave the phone.
 * ML Kit needs a development build; in Expo Go and the web preview it isn't there, and the app
 * asks the customer to type what's printed instead.
 */
export const ocrAvailable = Platform.OS !== "web" && !!NativeModules.TextRecognition;

export async function recognizeText(uri: string): Promise<string> {
  if (!ocrAvailable) throw new Error("Reading text needs the SmartExpiry app build, not Expo Go or the web preview.");
  const { default: TextRecognition } = await import("@react-native-ml-kit/text-recognition");
  const r = await TextRecognition.recognize(uri);
  return r.text;
}
