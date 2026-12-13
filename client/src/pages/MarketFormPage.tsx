import React, { useState, useEffect, useRef } from "react";
import { Camera, MapPin, Send, Plus, Trash2, PenLine } from "lucide-react";
import SignaturePad from "../components/SignaturePad";

export interface MarketingProduct {
  id: string;
  name: string;
  is_active: boolean;
  created_at?: string;
}

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3001/api";

type PaymentMode = "upi" | "cash" | "bank_transfer";
type NamedItem = { id: string; name: string; is_active: boolean };

const PAYMENT_MODES: { value: PaymentMode; label: string }[] = [
  { value: "upi", label: "UPI" },
  { value: "cash", label: "Cash" },
  { value: "bank_transfer", label: "Bank Transfer" },
];

/* Dropdown lists are cached locally so a slow / failed API call on mobile
   (e.g. serverless cold start, flaky network) never leaves a dropdown empty. */
const CACHE_PREFIX = "market_form_list_";

const readCachedList = <T,>(key: string): T[] => {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writeCachedList = (key: string, list: unknown[]) => {
  try {
    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(list));
  } catch {
    /* storage unavailable (private mode etc.) — cache is optional */
  }
};

/** Fetch a list endpoint with timeout + exponential-backoff retries. Returns null if all attempts fail. */
const fetchListWithRetry = async <T,>(path: string, attempts = 3): Promise<T[] | null> => {
  for (let i = 0; i < attempts; i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(`${API_BASE_URL}${path}`, { signal: controller.signal, cache: "no-store" });
      if (response.ok) {
        const data = await response.json();
        return Array.isArray(data.data) ? data.data : [];
      }
    } catch (err) {
      console.error(`Failed to fetch ${path} (attempt ${i + 1}/${attempts})`, err);
    } finally {
      clearTimeout(timer);
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
  }
  return null;
};

/** Downscale + JPEG-compress a camera image to keep mobile upload payloads small. */
const compressImage = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onloadend = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Could not read image"));
      img.onload = () => {
        const canvas = document.createElement("canvas");
        let width = img.width;
        let height = img.height;
        // Opt 6: Reduced from 1200 to 800 for smaller payloads over mobile networks
        const maxDimension = 800;

        if (width > height) {
          if (width > maxDimension) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          }
        } else {
          if (height > maxDimension) {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx?.drawImage(img, 0, 0, width, height);

        // Opt 6: Adaptive quality — start at 0.7, drop to 0.5 if result > ~500KB
        let compressedBase64 = canvas.toDataURL("image/jpeg", 0.7);
        if (compressedBase64.length > 680000) {
          compressedBase64 = canvas.toDataURL("image/jpeg", 0.5);
        }
        resolve(compressedBase64);
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });

const MarketFormPage: React.FC = () => {
  const [productsList, setProductsList] = useState<MarketingProduct[]>(() => readCachedList<MarketingProduct>("products"));
  const [teamList, setTeamList] = useState<NamedItem[]>(() => readCachedList<NamedItem>("team"));
  const [areaList, setAreaList] = useState<NamedItem[]>(() => readCachedList<NamedItem>("areas"));
  const [teamLoading, setTeamLoading] = useState(false);
  const [areasLoading, setAreasLoading] = useState(false);

  // Form State
  const [date, setDate] = useState<string>(new Date().toISOString().split("T")[0]);
  const [timeOfVisit, setTimeOfVisit] = useState<string>(
    new Date().toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit" })
  );
  const [doctorShopName, setDoctorShopName] = useState("");
  const [area, setArea] = useState("");
  const [productsDiscussed, setProductsDiscussed] = useState<string[]>([]);
  const [samplesGiven, setSamplesGiven] = useState("");
  const [marketingPersonName, setMarketingPersonName] = useState("");
  const [orderTaken, setOrderTaken] = useState(false);
  const [orderDetails, setOrderDetails] = useState<{ product_name: string; quantity: number | string }[]>([]);
  const [photoProofBase64, setPhotoProofBase64] = useState<string>("");
  const [location, setLocation] = useState<{ latitude: number; longitude: number } | null>(null);

  // Payment collection
  const [paymentTaken, setPaymentTaken] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentMode, setPaymentMode] = useState<PaymentMode | "">("");
  const [upiPhotoBase64, setUpiPhotoBase64] = useState("");
  const [signature, setSignature] = useState<{ dataUrl: string; signedAt: string } | null>(null);
  const [isSignOpen, setIsSignOpen] = useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitSuccess, setSubmitSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const upiInputRef = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);

  const isUpi = paymentTaken && paymentMode === "upi";
  const amountNumber = Number(paymentAmount);
  const canSign = paymentTaken && amountNumber > 0 && paymentMode !== "" && doctorShopName.trim() !== "";

  useEffect(() => {
    fetchProducts();
    fetchTeam();
    fetchAreas();
    getLocation();
  }, []);

  // The doctor signs off on a specific doctor/amount/mode — any change invalidates the signature.
  useEffect(() => {
    setSignature(null);
  }, [paymentAmount, paymentMode, doctorShopName]);

  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [error]);

  const fetchProducts = async () => {
    const list = await fetchListWithRetry<MarketingProduct>("/marketing/products");
    if (list) {
      setProductsList(list);
      writeCachedList("products", list);
    }
  };

  const fetchTeam = async () => {
    setTeamLoading(true);
    const list = await fetchListWithRetry<NamedItem>("/marketing/team");
    if (list) {
      setTeamList(list);
      writeCachedList("team", list);
    }
    setTeamLoading(false);
  };

  const fetchAreas = async () => {
    setAreasLoading(true);
    const list = await fetchListWithRetry<NamedItem>("/marketing/areas");
    if (list) {
      setAreaList(list);
      writeCachedList("areas", list);
    }
    setAreasLoading(false);
  };

  const getLocation = () => {
    if ("geolocation" in navigator) {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          setLocation({
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
          });
        },
        (error) => {
          console.error("Location error", error);
        }
      );
    }
  };

  const handleImageCapture =
    (setter: (base64: string) => void) => async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        setter(await compressImage(file));
      } catch (err) {
        console.error("Image processing failed", err);
        setError("Could not process the photo. Please try again.");
      }
    };

  const handleAddOrderItem = () => {
    setOrderDetails([...orderDetails, { product_name: "", quantity: 1 }]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!doctorShopName || !area) {
      setError("Please fill in all required fields.");
      return;
    }
    if (paymentTaken) {
      if (!(amountNumber > 0)) {
        setError("Please enter the amount collected.");
        return;
      }
      if (!paymentMode) {
        setError("Please select the payment mode.");
        return;
      }
      if (paymentMode === "upi" && !upiPhotoBase64) {
        setError("Please take a photo of the UPI payment confirmation.");
        return;
      }
      if (!signature) {
        setError("Please get the doctor's acknowledgment signature.");
        return;
      }
    }
    if (!isUpi && !photoProofBase64) {
      setError("Please take a live photo proof.");
      return;
    }

    setIsSubmitting(true);
    setError(null);

    try {
      const response = await fetch(`${API_BASE_URL}/marketing/responses`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date,
          time_of_visit: timeOfVisit,
          marketing_person_name: marketingPersonName,
          doctor_shop_name: doctorShopName,
          area,
          products_discussed: productsDiscussed,
          samples_given: samplesGiven,
          order_taken: orderTaken,
          order_details: orderTaken ? orderDetails : [],
          // For UPI payments the UPI confirmation photo replaces the live photo proof
          photo_proof_base64: isUpi ? null : photoProofBase64,
          location: location,
          payment_taken: paymentTaken,
          payment_amount: paymentTaken ? amountNumber : null,
          payment_mode: paymentTaken ? paymentMode : null,
          upi_screenshot_base64: isUpi ? upiPhotoBase64 : null,
          doctor_signature_base64: paymentTaken ? signature?.dataUrl ?? null : null,
          signed_at: paymentTaken ? signature?.signedAt ?? null : null,
        }),
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || "Failed to submit");
      }

      setSubmitSuccess(true);
      // Reset form fields
      setMarketingPersonName("");
      setDoctorShopName("");
      setArea("");
      setProductsDiscussed([]);
      setSamplesGiven("");
      setOrderTaken(false);
      setOrderDetails([]);
      setPhotoProofBase64("");
      if (fileInputRef.current) fileInputRef.current.value = "";
      setPaymentTaken(false);
      setPaymentAmount("");
      setPaymentMode("");
      setUpiPhotoBase64("");
      setSignature(null);
      if (upiInputRef.current) upiInputRef.current.value = "";

      // Opt 4: Instead of a full page reload, reset state in-place after showing success
      setTimeout(() => {
        setSubmitSuccess(false);
        // Reset date/time to current values for the next report
        setDate(new Date().toISOString().split("T")[0]);
        setTimeOfVisit(new Date().toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit" }));
        // Re-fetch dynamic data and location
        fetchProducts();
        fetchTeam();
        fetchAreas();
        getLocation();
      }, 2000);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setIsSubmitting(false);
    }
  };



  if (submitSuccess) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="bg-white p-8 rounded-xl shadow-lg max-w-md w-full text-center">
          <div className="w-16 h-16 bg-green-100 text-green-500 rounded-full flex items-center justify-center mx-auto mb-4">
            <Send className="w-8 h-8" />
          </div>
          <h2 className="text-2xl font-bold font-playfair text-antique-brown mb-2">Form Submitted</h2>
          <p className="text-gray-600 mb-6">Your marketing response was successfully recorded.</p>
          <button
            onClick={() => {
              setSubmitSuccess(false);
              setDate(new Date().toISOString().split("T")[0]);
              setTimeOfVisit(new Date().toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit" }));
              fetchProducts();
              fetchTeam();
              fetchAreas();
              getLocation();
            }}
            className="bg-ayur-red text-white px-6 py-2 rounded-lg font-medium hover:bg-ayur-red/90 transition-colors w-full"
          >
            Submit Another
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto p-4 sm:p-6 lg:p-8 pt-24 sm:pt-32">
      <div className="bg-white rounded-2xl shadow-xl overflow-hidden border border-cream-200">
        <div className="bg-antique-brown p-6 sm:p-8 text-cream-50">
          <h1 className="text-2xl sm:text-3xl font-playfair font-bold">Marketing Report</h1>
          <p className="text-cream-200 mt-2 font-noto">Log your daily visits and orders.</p>
        </div>

        <form 
          onSubmit={handleSubmit} 
          onInvalid={(e) => {
            const form = e.currentTarget;
            const firstInvalid = form.querySelector(':invalid') as HTMLInputElement;
            if (firstInvalid && firstInvalid === e.target) {
              if (firstInvalid.type === 'file') {
                firstInvalid.parentElement?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              } else {
                firstInvalid.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }
              firstInvalid.focus();
            }
          }}
          className="p-6 sm:p-8 space-y-6"
        >
          {error && (
            <div ref={errorRef} className="p-4 bg-red-50 text-red-700 rounded-lg text-sm">{error}</div>
          )}

          {/* Date and Time */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Date *</label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full p-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-ayur-red"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Time of Visit *</label>
              <input
                type="time"
                required
                value={timeOfVisit}
                onChange={(e) => setTimeOfVisit(e.target.value)}
                className="w-full p-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-ayur-red"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Marketing Person Name *</label>
            <select
              required
              value={marketingPersonName}
              onChange={(e) => setMarketingPersonName(e.target.value)}
              onFocus={() => { if (teamList.length === 0 && !teamLoading) fetchTeam(); }}
              className="w-full p-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-ayur-red"
            >
              <option value="">
                {teamList.length === 0 ? (teamLoading ? "Loading names..." : "Could not load names — tap again to retry") : "Select Your Name"}
              </option>
              {teamList.filter(t => t.is_active).map(t => (
                <option key={t.id} value={t.name}>{t.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Doctor / Shop Name *</label>
            <input
              type="text"
              required
              value={doctorShopName}
              onChange={(e) => setDoctorShopName(e.target.value)}
              className="w-full p-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-ayur-red"
              placeholder="Enter name"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Area *</label>
            <select
              required
              value={area}
              onChange={(e) => setArea(e.target.value)}
              onFocus={() => { if (areaList.length === 0 && !areasLoading) fetchAreas(); }}
              className="w-full p-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-ayur-red"
            >
              <option value="">
                {areaList.length === 0 ? (areasLoading ? "Loading areas..." : "Could not load areas — tap again to retry") : "Select Area"}
              </option>
              {areaList.filter(a => a.is_active).map(a => <option key={a.id} value={a.name}>{a.name}</option>)}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Products Discussed</label>
            <div className="flex flex-wrap gap-2 text-sm">
              {productsList.filter(p => p.is_active).map(product => (
                <label key={product.id} className={`flex items-center gap-2 p-2 border rounded-lg cursor-pointer transition-all ${productsDiscussed.includes(product.name) ? 'bg-ayur-red text-white border-ayur-red shadow-md font-medium' : 'hover:bg-gray-50 bg-white text-gray-700 border-gray-300'}`}>
                  <input
                    type="checkbox"
                    checked={productsDiscussed.includes(product.name)}
                    onChange={(e) => {
                      if (e.target.checked) setProductsDiscussed([...productsDiscussed, product.name]);
                      else setProductsDiscussed(productsDiscussed.filter(p => p !== product.name));
                    }}
                    className="hidden"
                  />
                  <span>{product.name}</span>
                </label>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Samples Given</label>
            <input
              type="text"
              value={samplesGiven}
              onChange={(e) => setSamplesGiven(e.target.value)}
              className="w-full p-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-ayur-red"
              placeholder="e.g. 2 x Syrup"
            />
          </div>

          <div className="border-t border-gray-200 pt-6">
            <div className="mb-4">
              <label className="block text-sm font-medium text-gray-700 mb-3">Did you take an order? *</label>
              <div className="flex bg-gray-100/80 p-1.5 rounded-xl border border-gray-200 shadow-inner">
                <button
                  type="button"
                  onClick={() => {
                    setOrderTaken(false);
                    setOrderDetails([]); // clear order details if they switch to No
                  }}
                  className={`flex-1 py-3 px-4 rounded-lg font-bold text-[15px] transition-all duration-200 flex items-center justify-center gap-2 ${!orderTaken ? 'bg-white text-gray-800 shadow-sm border border-gray-200/50' : 'text-gray-500 hover:text-gray-700 hover:bg-gray-200/50'}`}
                >
                  No Order
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOrderTaken(true);
                    if (orderDetails.length === 0) setOrderDetails([{ product_name: "", quantity: 1 }]);
                  }}
                  className={`flex-1 py-3 px-4 rounded-lg font-bold text-[15px] transition-all duration-200 flex items-center justify-center gap-2 ${orderTaken ? 'bg-green-500 text-white shadow ring-2 ring-green-500/20' : 'text-gray-500 hover:text-gray-700 hover:bg-gray-200/50'}`}
                >
                  Yes, Order Taken
                </button>
              </div>
            </div>

            {orderTaken && (
              <div className="space-y-4 bg-gray-50 p-4 rounded-lg">
                <h3 className="font-medium text-gray-700 mb-2">Order Details</h3>
                {orderDetails.map((item, index) => (
                  <div key={index} className="flex gap-2 items-center">
                    <select
                      value={item.product_name}
                      onChange={(e) => {
                        const newDetails = [...orderDetails];
                        newDetails[index].product_name = e.target.value;
                        setOrderDetails(newDetails);
                      }}
                      className="flex-1 p-2 border border-gray-300 rounded-lg text-sm"
                      required
                    >
                      <option value="">Select Product</option>
                      {productsList.filter(p => p.is_active).map(p => (
                        <option key={p.id} value={p.name}>{p.name}</option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min="1"
                      required
                      value={item.quantity}
                      onChange={(e) => {
                        const newDetails = [...orderDetails];
                        newDetails[index].quantity = e.target.value === "" ? "" : parseInt(e.target.value) || 1;
                        setOrderDetails(newDetails);
                      }}
                      className="w-20 p-2 border border-gray-300 rounded-lg text-sm"
                      placeholder="Qty"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setOrderDetails(orderDetails.filter((_, i) => i !== index));
                      }}
                      className="p-2 text-red-500 hover:text-red-700 hover:bg-red-50 rounded"
                    >
                      <Trash2 className="w-5 h-5" />
                    </button>
                  </div>
                ))}
                
                <button
                  type="button"
                  onClick={handleAddOrderItem}
                  className="text-sm flex items-center text-ayur-red font-medium hover:text-ayur-red/80"
                >
                  <Plus className="w-4 h-4 mr-1" /> Add Product
                </button>
              </div>
            )}
          </div>

          <div className="border-t border-gray-200 pt-6">
            <div className="mb-4">
              <label className="block text-sm font-medium text-gray-700 mb-3">Did you take a payment? *</label>
              <div className="flex bg-gray-100/80 p-1.5 rounded-xl border border-gray-200 shadow-inner">
                <button
                  type="button"
                  onClick={() => {
                    setPaymentTaken(false);
                    setPaymentAmount("");
                    setPaymentMode("");
                    setUpiPhotoBase64("");
                    setSignature(null);
                  }}
                  className={`flex-1 py-3 px-4 rounded-lg font-bold text-[15px] transition-all duration-200 flex items-center justify-center gap-2 ${!paymentTaken ? 'bg-white text-gray-800 shadow-sm border border-gray-200/50' : 'text-gray-500 hover:text-gray-700 hover:bg-gray-200/50'}`}
                >
                  No
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentTaken(true)}
                  className={`flex-1 py-3 px-4 rounded-lg font-bold text-[15px] transition-all duration-200 flex items-center justify-center gap-2 ${paymentTaken ? 'bg-green-500 text-white shadow ring-2 ring-green-500/20' : 'text-gray-500 hover:text-gray-700 hover:bg-gray-200/50'}`}
                >
                  Yes, Payment Taken
                </button>
              </div>
            </div>

            {paymentTaken && (
              <div className="space-y-5 bg-gray-50 p-4 rounded-lg">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Amount Collected (₹) *</label>
                  <input
                    type="number"
                    inputMode="decimal"
                    min="1"
                    step="any"
                    required
                    value={paymentAmount}
                    onChange={(e) => setPaymentAmount(e.target.value)}
                    className="w-full p-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-ayur-red bg-white"
                    placeholder="Enter amount"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Payment Mode *</label>
                  <div className="grid grid-cols-3 gap-2">
                    {PAYMENT_MODES.map((m) => (
                      <button
                        key={m.value}
                        type="button"
                        onClick={() => setPaymentMode(m.value)}
                        className={`py-2.5 px-2 rounded-lg border text-sm font-semibold transition-all ${paymentMode === m.value ? 'bg-ayur-red text-white border-ayur-red shadow-md' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                {paymentMode === "upi" && (
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">UPI Payment Confirmation Photo *</label>
                    <div className="flex flex-col items-center justify-center p-6 border-2 border-dashed border-gray-300 rounded-lg bg-white relative overflow-hidden">
                      {upiPhotoBase64 ? (
                        <img src={upiPhotoBase64} alt="UPI confirmation" className="max-h-64 object-contain rounded-lg shadow-sm" />
                      ) : (
                        <div className="text-center text-gray-500">
                          <Camera className="w-10 h-10 mx-auto mb-2 opacity-50" />
                          <p className="text-sm">Tap to photograph the payment confirmation screen</p>
                        </div>
                      )}
                      {/* Live camera only (same as live photo proof) — reduces gallery spoofing */}
                      <input
                        ref={upiInputRef}
                        type="file"
                        accept="image/*"
                        capture="environment"
                        onChange={handleImageCapture(setUpiPhotoBase64)}
                        required={!upiPhotoBase64}
                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Doctor Acknowledgment Sign *</label>
                  {signature ? (
                    <div className="bg-white border border-gray-300 rounded-lg p-3">
                      <img src={signature.dataUrl} alt="Doctor signature" className="max-h-28 mx-auto object-contain" />
                      <div className="flex items-center justify-between mt-2 text-xs text-gray-500">
                        <span>Signed {new Date(signature.signedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</span>
                        <button type="button" onClick={() => setIsSignOpen(true)} className="text-ayur-red font-medium">
                          Re-sign
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={!canSign}
                        onClick={() => setIsSignOpen(true)}
                        className={`w-full py-3 rounded-lg border-2 border-dashed font-semibold flex items-center justify-center gap-2 transition-colors ${canSign ? 'border-ayur-red text-ayur-red bg-white hover:bg-red-50' : 'border-gray-300 text-gray-400 bg-gray-100 cursor-not-allowed'}`}
                      >
                        <PenLine className="w-5 h-5" /> Get Doctor's Signature
                      </button>
                      {!canSign && (
                        <p className="text-xs text-gray-500 mt-1">Enter doctor/shop name, amount and payment mode first.</p>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>

          {!isUpi && (
          <div className="border-t border-gray-200 pt-6">
            <label className="block text-sm font-medium text-gray-700 mb-2">Live Photo Proof *</label>
            <div className="flex flex-col items-center justify-center p-6 border-2 border-dashed border-gray-300 rounded-lg bg-gray-50 relative overflow-hidden">
              {photoProofBase64 ? (
                <img src={photoProofBase64} alt="Proof" className="max-h-64 object-contain rounded-lg shadow-sm" />
              ) : (
                <div className="text-center text-gray-500">
                  <Camera className="w-10 h-10 mx-auto mb-2 opacity-50" />
                  <p className="text-sm">Tap to open camera</p>
                </div>
              )}
              {/* `capture="environment"` strictly opens rear camera automatically reducing gallery spoofing */}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleImageCapture(setPhotoProofBase64)}
                required={!photoProofBase64}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
            </div>
          </div>
          )}

          {location && (
            <div className="flex items-center gap-2 text-sm text-green-700 bg-green-50 p-3 rounded-lg">
              <MapPin className="w-4 h-4" />
              <span>Location captured: {location.latitude.toFixed(4)}, {location.longitude.toFixed(4)}</span>
            </div>
          )}
          {!location && (
            <div className="flex items-center gap-2 text-sm text-yellow-700 bg-yellow-50 p-3 rounded-lg">
              <MapPin className="w-4 h-4" />
              <span>Fetching location... Ensure location permissions are granted.</span>
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            className={`w-full py-3 sm:py-4 rounded-xl text-white font-semibold text-lg flex items-center justify-center gap-2 ${
              isSubmitting ? "bg-gray-400 cursor-not-allowed" : "bg-ayur-red hover:bg-ayur-red/90 shadow-md"
            }`}
          >
            {isSubmitting ? "Submitting..." : "Submit Report"}
          </button>
        </form>
      </div>

      {paymentMode && (
        <SignaturePad
          open={isSignOpen}
          doctorName={doctorShopName}
          amount={amountNumber}
          paymentMode={paymentMode}
          onCancel={() => setIsSignOpen(false)}
          onConfirm={(dataUrl, signedAt) => {
            setSignature({ dataUrl, signedAt });
            setIsSignOpen(false);
          }}
        />
      )}
    </div>
  );
};

export default MarketFormPage;
