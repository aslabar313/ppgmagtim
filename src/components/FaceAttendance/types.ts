export type FaceRegistrationStatus =
  | "BELUM_TERDAFTAR"
  | "PROSES_REGISTRASI"
  | "BERHASIL_TERDAFTAR"
  | "GAGAL"
  | "PERLU_REGISTRASI_ULANG";

export interface FaceProfile {
  id: string;
  generusId: string;
  registrationStatus: FaceRegistrationStatus;
  modelVersion: string;
  qualityScore: number;
  livenessVerified: boolean;
  consentGiven: boolean;
  registeredAt?: string;
  updatedAt: string;
  createdBy?: string;
  faceTemplate?: number[];
}

export interface FaceEnrollment {
  id: string;
  generusId: string;
  status: "active" | "inactive" | "revoked";
  registrationStatus?: FaceRegistrationStatus;
  modelVersion: string;
  enrolledBy: string;
  consentAcknowledged: boolean;
  qualityScore?: number;
  livenessVerified?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface FaceTemplate {
  id: string;
  enrollmentId: string;
  generusId: string;
  embedding: number[];
  qualityScore: number;
  isActive: boolean;
  createdAt: string;
}

export type FaceScanStatusResult =
  | "success"
  | "already_present"
  | "duplicate_rejected"
  | "unrecognized"
  | "poor_quality"
  | "multi_face"
  | "liveness_failed"
  | "verification_failed"
  | "manual_fallback";

export interface FaceScanEvent {
  id: string;
  kegiatanId?: string;
  sessionName: string;
  kelompok: string;
  tanggal: string;
  matchedGenerusId?: string;
  matchedNama?: string;
  confidenceScore?: number;
  livenessScore?: number;
  statusResult: FaceScanStatusResult;
  failureReason?: string;
  scannedBy?: string;
  deviceInfo?: string;
  createdAt: string;
}

export interface AttendanceCorrection {
  id: string;
  presensiId: string;
  generusId: string;
  oldStatus: string;
  newStatus: string;
  reason: string;
  correctedBy: string;
  createdAt: string;
}

export type FaceQualityReason =
  | "OK"
  | "CAMERA_NOT_READY"
  | "MODEL_NOT_READY"
  | "NO_FACE"
  | "MULTI_FACE"
  | "TOO_SMALL"
  | "TOO_CLOSE"
  | "CROPPED"
  | "POSE_OFF"
  | "TOO_DARK"
  | "TOO_BRIGHT"
  | "BLURRY";

export interface FaceBoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
  frameWidth: number;
  frameHeight: number;
  score: number;
}

export type FaceDiagnosticLevel = "OK" | "WARN" | "ERROR" | "IDLE";

export type FaceAuditStatus = "BERHASIL" | "GAGAL" | "PERLU DIPERIKSA";

export interface FaceMatchAuditSnapshot {
  attemptedAt: string;
  matched: boolean;
  matchedGenerusName?: string;
  candidateCount: number;
  bestSimilarityPercent?: number;
  bestDistance?: number;
  thresholdPercent: number;
  thresholdDistance: number;
  livenessPassed: boolean;
  livenessLabel: string;
  rejectionCode: string;
  rejectionReason: string;
}

export interface FaceDiagnosticsSnapshot {
  cameraPermission: { status: FaceDiagnosticLevel; label: string };
  camera: { status: FaceDiagnosticLevel; label: string };
  videoReady: { status: FaceDiagnosticLevel; label: string };
  videoResolution: { status: FaceDiagnosticLevel; label: string };
  videoStream: { status: FaceDiagnosticLevel; label: string };
  aiLibrary: { status: FaceDiagnosticLevel; label: string };
  aiModel: { status: FaceDiagnosticLevel; label: string };
  detectionLoop: { status: FaceDiagnosticLevel; label: string };
  faceDetection: { status: FaceDiagnosticLevel; label: string };
  facialLandmark: { status: FaceDiagnosticLevel; label: string };
  livenessDetection: { status: FaceDiagnosticLevel; label: string };
  faceEmbedding: { status: FaceDiagnosticLevel; label: string };
  faceMatching: { status: FaceDiagnosticLevel; label: string };
  databaseConnection: { status: FaceDiagnosticLevel; label: string };
  backend?: string;
  detectorUsed?: string;
  modelLoadTimeMs?: number;
  lastDetectionMs?: number;
  technicalError?: string;
  diagnosticLog?: string[];
  updatedAt?: string;
}

export interface FaceQualityResult {
  isValid: boolean;
  brightness: number; // 0 - 255
  faceDetected: boolean;
  faceCount: number;
  sharpness: number; // 0 - 100
  blurScore?: number; // Laplacian variance
  centered?: boolean;
  cropped?: boolean;
  qualityReason?: FaceQualityReason;
  boundingBox?: FaceBoundingBox;
  landmarkPoints?: Array<{ x: number; y: number }>;
  detectorUsed?: "tiny" | "ssd";
  processingTimeMs?: number;
  detectionError?: string;
  guidance?: string;
  message?: string;
}

export interface MatchCandidate {
  generusId: string;
  distance: number;
  confidence: number; // 0 - 100%
  secondBestDistance?: number;
  margin?: number;
  ambiguous?: boolean;
}
