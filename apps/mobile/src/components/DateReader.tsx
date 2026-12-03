import { useRef, useState } from "react";
import { Modal, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { parseTypedDate, readPackDates, type ExpirySuggestion } from "@smartexpiry/shared";
import { fmtDate } from "@/lib/format";
import { ocrAvailable, recognizeText } from "@/lib/ocr";
import { Button, C, Card, Chip, ErrorNote, Field, Notice, P, Row } from "./ui";

export type DateSource = "OCR_CONFIRMED" | "MANUAL";

/**
 * FR-APP-03: read the printed date with the camera (on-device ML Kit) or type it. Whatever was read
 * is only a suggestion: nothing is used until the customer taps "Use this date".
 */
export function DateReader({ onConfirm, onCancel }: { onConfirm: (date: string, source: DateSource, reason: string) => void; onCancel?: () => void }) {
  const [typed, setTyped] = useState("");
  const [suggestions, setSuggestions] = useState<ExpirySuggestion[] | null>(null);
  const [fromCamera, setFromCamera] = useState(false);
  const [picked, setPicked] = useState<ExpirySuggestion | null>(null);
  const [readText, setReadText] = useState<string | null>(null);
  const [camera, setCamera] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const fromTyped = () => {
    setError(null); setFromCamera(false); setReadText(null);
    const exact = parseTypedDate(typed);
    if (exact) { setSuggestions([]); setPicked({ date: exact, confidence: "high", kind: "EXPIRY", reason: `Typed: ${typed.trim()}` }); return; }
    // Perhaps they typed the whole label, e.g. "Mfd 01/2026 best before 9 months".
    const r = readPackDates(typed);
    setSuggestions(r.suggestions); setPicked(null);
    if (!r.suggestions.length) setError(new Error("We couldn't find a date in that. Try 31/03/2027 or 03/27."));
  };

  const fromPhoto = (text: string) => {
    setCamera(false); setFromCamera(true); setReadText(text); setPicked(null);
    const r = readPackDates(text);
    setSuggestions(r.suggestions);
    setError(r.suggestions.length ? null : new Error("No date found in the photo. Try again closer to the date, or type it."));
  };

  return (
    <Card style={{ borderColor: C.brand }}>
      <P muted small>Dates read from a pack are suggestions. Check against the pack before you use one.</P>
      {ocrAvailable
        ? <Button kind="secondary" title="Read the date from the pack" onPress={() => setCamera(true)} />
        : <Notice>Reading dates with the camera needs the SmartExpiry app on your phone (not Expo Go or the web preview). Type what's printed instead.</Notice>}
      <Field label="Or type the date (or the text printed on the pack)" placeholder="31/03/2027, 03/27, or 'Mfd 01/26 best before 9 months'"
        value={typed} onChangeText={setTyped} onSubmitEditing={fromTyped} autoCapitalize="characters" />
      <Button kind="secondary" small title="Find the date" onPress={fromTyped} disabled={!typed.trim()} />
      <ErrorNote error={error} />

      {readText ? <P muted small>Read from the photo: “{readText.replace(/\s+/g, " ").slice(0, 160)}”</P> : null}
      {suggestions?.map((sg) => (
        <Row key={sg.date + sg.kind} style={{ justifyContent: "space-between" }}>
          <View style={{ flex: 1 }}>
            <P>{fmtDate(sg.date)}</P>
            <P muted small>{sg.reason}</P>
          </View>
          <Chip label={sg.confidence === "high" ? "Likely" : sg.confidence === "medium" ? "Check" : "Guess"} tone={sg.confidence === "high" ? "green" : "amber"} />
          <Button small kind={picked === sg ? "primary" : "secondary"} title="Pick" onPress={() => setPicked(sg)} />
        </Row>
      ))}

      {picked ? (
        <Card style={{ backgroundColor: C.brandSoft, borderColor: C.brandSoft }}>
          <P>Use <P style={{ fontWeight: "700" }}>{fmtDate(picked.date)}</P> as the expiry date?</P>
          <Row>
            <View style={{ flex: 1 }}><Button title="Use this date" onPress={() => onConfirm(picked.date, fromCamera ? "OCR_CONFIRMED" : "MANUAL", picked.reason)} /></View>
            <View style={{ flex: 1 }}><Button kind="secondary" title="Not this one" onPress={() => setPicked(null)} /></View>
          </Row>
        </Card>
      ) : null}
      {onCancel ? <Button kind="ghost" small title="Cancel" onPress={onCancel} /> : null}

      <Modal visible={camera} animationType="slide" onRequestClose={() => setCamera(false)}>
        <PackCamera onText={fromPhoto} onClose={() => setCamera(false)} />
      </Modal>
    </Card>
  );
}

function PackCamera({ onText, onClose }: { onText: (t: string) => void; onClose: () => void }) {
  const [permission, requestPermission] = useCameraPermissions();
  const ref = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const shoot = async () => {
    setBusy(true); setError(null);
    try {
      const pic = await ref.current?.takePictureAsync({ quality: 0.8 });
      if (!pic) throw new Error("The camera didn't return a photo.");
      onText(await recognizeText(pic.uri));
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  if (!permission) return <View style={{ flex: 1, backgroundColor: "#000" }} />;
  if (!permission.granted) {
    return (
      <View style={{ flex: 1, padding: 24, justifyContent: "center", gap: 12 }}>
        <P>SmartExpiry needs the camera to read the date. The photo stays on your phone.</P>
        <Button title="Allow camera" onPress={requestPermission} />
        <Button kind="ghost" title="Cancel" onPress={onClose} />
      </View>
    );
  }
  return (
    <View style={{ flex: 1, backgroundColor: "#000" }}>
      <CameraView ref={ref} style={{ flex: 1 }} facing="back" onCameraReady={() => setReady(true)} />
      <View style={{ padding: 16, gap: 10, backgroundColor: "#000" }}>
        <P style={{ color: "#fff" }}>Fill the frame with the printed date (Best before, Exp, Use by, Mfd).</P>
        <ErrorNote error={error} />
        <Button title="Read date" onPress={shoot} busy={busy} disabled={!ready} />
        <Button kind="secondary" title="Cancel" onPress={onClose} />
      </View>
    </View>
  );
}
