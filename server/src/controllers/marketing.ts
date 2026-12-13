import { Request, Response } from 'express';
import { supabase } from '../models/supabase';

// Helper for error handling
const handleError = (res: Response, error: any, message: string) => {
  console.error(`${message}:`, error);
  res.status(500).json({
    success: false,
    error: error.message || message,
  });
};

/* ------------------------------------------------------------------ */
/*  Generic CRUD factory for marketing entities (products/areas/team) */
/* ------------------------------------------------------------------ */

interface CrudOptions {
  tableName: string;
  entityName: string;
  orderBy?: { column: string; ascending: boolean }[];
}

const createCrudHandlers = ({ tableName, entityName, orderBy }: CrudOptions) => ({
  getAll: async (req: Request, res: Response): Promise<void> => {
    try {
      let query = (supabase.from as any)(tableName).select('*');

      // Apply ordering
      if (orderBy && orderBy.length > 0) {
        for (const o of orderBy) {
          query = query.order(o.column, { ascending: o.ascending });
        }
      } else {
        query = query.order('created_at', { ascending: false });
      }

      const { data, error } = await query;
      if (error) throw error;
      res.status(200).json({ success: true, data });
    } catch (error) {
      handleError(res, error, `Failed to fetch ${entityName}s`);
    }
  },

  add: async (req: Request, res: Response): Promise<void> => {
    try {
      const { name, is_active } = req.body;
      if (!name) {
        res.status(400).json({ success: false, error: 'Name is required' });
        return;
      }

      const { data, error } = await (supabase.from as any)(tableName)
        .insert([{ name, is_active: is_active ?? true }])
        .select()
        .single();

      if (error) throw error;
      res.status(201).json({ success: true, data });
    } catch (error) {
      handleError(res, error, `Failed to add ${entityName}`);
    }
  },

  remove: async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const { error } = await (supabase.from as any)(tableName)
        .delete()
        .eq('id', id);

      if (error) throw error;
      res.status(200).json({ success: true, message: 'Deleted successfully' });
    } catch (error) {
      handleError(res, error, `Failed to delete ${entityName}`);
    }
  },
});

/* --- Marketing Products --- */

const productHandlers = createCrudHandlers({
  tableName: 'marketing_products',
  entityName: 'marketing product',
  orderBy: [
    { column: 'sequence', ascending: true },
    { column: 'created_at', ascending: false },
  ],
});

export const getMarketingProducts = productHandlers.getAll;
export const addMarketingProduct = productHandlers.add;
export const deleteMarketingProduct = productHandlers.remove;

// Opt 1: Batch reorder using a single Supabase RPC call instead of N individual updates
export const reorderMarketingProducts = async (req: Request, res: Response): Promise<void> => {
  try {
    const { items } = req.body; // Array of { id, sequence }
    
    if (!items || !Array.isArray(items) || items.length === 0) {
      res.status(400).json({ success: false, error: 'Items array is required' });
      return;
    }

    const ids = items.map((item: any) => item.id);
    const sequences = items.map((item: any) => item.sequence);

    const { error } = await (supabase.rpc as any)('reorder_marketing_products', { ids, sequences });

    if (error) throw error;

    res.status(200).json({ success: true, message: 'Reordered successfully' });
  } catch (error) {
    handleError(res, error, 'Failed to reorder marketing products');
  }
};

/* --- Marketing Areas --- */

const areaHandlers = createCrudHandlers({
  tableName: 'marketing_areas',
  entityName: 'marketing area',
});

export const getMarketingAreas = areaHandlers.getAll;
export const addMarketingArea = areaHandlers.add;
export const deleteMarketingArea = areaHandlers.remove;

/* --- Marketing Team --- */

const teamHandlers = createCrudHandlers({
  tableName: 'marketing_team',
  entityName: 'marketing team member',
});

export const getMarketingTeam = teamHandlers.getAll;
export const addMarketingTeamMember = teamHandlers.add;
export const deleteMarketingTeamMember = teamHandlers.remove;

/* --- Marketing Responses --- */

export const getMarketingResponses = async (req: Request, res: Response) => {
  try {
    const { data, error } = await supabase
      .from('marketing_responses')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.status(200).json({ success: true, data });
  } catch (error) {
    handleError(res, error, 'Failed to fetch marketing responses');
  }
};

// Upload a base64 data-URL image to the Supabase "Marketing" bucket and return its public URL.
const uploadBase64Image = async (
  base64: string,
  prefix: string,
  contentType: 'image/jpeg' | 'image/png'
): Promise<string> => {
  // Strip the data:image prefix if present
  const base64Data = base64.replace(/^data:image\/\w+;base64,/, '');
  const buffer = Buffer.from(base64Data, 'base64');
  const ext = contentType === 'image/png' ? 'png' : 'jpg';
  const filename = `${prefix}_${Date.now()}_${Math.random().toString(36).substring(7)}.${ext}`;

  const { error: uploadError } = await supabase.storage
    .from('Marketing')
    .upload(filename, buffer, {
      contentType,
      upsert: false
    });

  if (uploadError) {
    console.error("Storage upload error:", uploadError);
    throw new Error(`Failed to upload ${prefix} image: ${uploadError.message}`);
  }

  const { data: { publicUrl } } = supabase.storage
    .from('Marketing')
    .getPublicUrl(filename);

  return publicUrl;
};

const PAYMENT_MODES = ['upi', 'cash', 'bank_transfer'] as const;
type PaymentMode = typeof PAYMENT_MODES[number];

export const submitMarketingResponse = async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      date,
      time_of_visit,
      marketing_person_name,
      doctor_shop_name,
      area,
      products_discussed,
      samples_given,
      order_taken,
      order_details,
      photo_proof_base64,
      location,
      payment_taken,
      payment_amount,
      payment_mode,
      upi_screenshot_base64,
      doctor_signature_base64,
      signed_at,
    } = req.body;

    // ---- Validation (before any upload) ----
    const paymentTaken = payment_taken === true;
    const isUpi = paymentTaken && payment_mode === 'upi';

    if (paymentTaken) {
      const amount = Number(payment_amount);
      if (payment_amount === null || payment_amount === undefined || payment_amount === '' || !Number.isFinite(amount) || amount <= 0) {
        res.status(400).json({ success: false, error: 'payment_amount must be a number greater than 0 when payment is taken' });
        return;
      }
      if (!PAYMENT_MODES.includes(payment_mode)) {
        res.status(400).json({ success: false, error: `payment_mode must be one of: ${PAYMENT_MODES.join(', ')}` });
        return;
      }
      if (isUpi && !upi_screenshot_base64) {
        res.status(400).json({ success: false, error: 'UPI screenshot is required when payment mode is UPI' });
        return;
      }
      if (!doctor_signature_base64) {
        res.status(400).json({ success: false, error: 'Doctor signature is required when payment is taken' });
        return;
      }
      if (!signed_at || Number.isNaN(Date.parse(signed_at))) {
        res.status(400).json({ success: false, error: 'signed_at must be a valid ISO timestamp when payment is taken' });
        return;
      }
    }

    if (!isUpi && !photo_proof_base64) {
      res.status(400).json({ success: false, error: 'Photo proof is required' });
      return;
    }

    // ---- Uploads to Supabase storage bucket "Marketing" ----
    let photo_proof_url: string | null = null;
    let upi_screenshot_url: string | null = null;
    let doctor_signature_url: string | null = null;

    try {
      if (photo_proof_base64) {
        photo_proof_url = await uploadBase64Image(photo_proof_base64, 'proof', 'image/jpeg');
      }
      if (paymentTaken) {
        if (isUpi) {
          upi_screenshot_url = await uploadBase64Image(upi_screenshot_base64, 'upi', 'image/jpeg');
        }
        doctor_signature_url = await uploadBase64Image(doctor_signature_base64, 'signature', 'image/png');
      }
    } catch (err: any) {
      console.error("Image upload failed", err);
      res.status(400).json({ success: false, error: err.message });
      return;
    }

    const { data, error } = await (supabase.from as any)('marketing_responses')
      .insert([{
        date,
        time_of_visit,
        marketing_person_name,
        doctor_shop_name,
        area,
        products_discussed,
        samples_given,
        order_taken,
        order_details,
        photo_proof_url,
        location,
        status: 'pending',
        pay_status: order_taken ? 'pay_pending' : null,
        advance_amount: null,
        payment_taken: paymentTaken,
        payment_amount: paymentTaken ? Number(payment_amount) : null,
        payment_mode: paymentTaken ? (payment_mode as PaymentMode) : null,
        upi_screenshot_url,
        doctor_signature_url,
        signed_at: paymentTaken ? signed_at : null,
      }])
      .select()
      .single();

    if (error) throw error;
    res.status(201).json({ success: true, data });
  } catch (error) {
    handleError(res, error, 'Failed to submit marketing response');
  }
};

export const updateMarketingResponseStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (!status) {
      res.status(400).json({ success: false, error: 'Status is required' });
      return;
    }

    const { data, error } = await (supabase.from as any)('marketing_responses')
      .update({ status })
      .eq('id', id)
      .select()
      .single();

    if (error) throw error;
    res.status(200).json({ success: true, data });
  } catch (error) {
    handleError(res, error, 'Failed to update response status');
  }
};

export const updateMarketingPayStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { pay_status, advance_amount } = req.body;

    if (!pay_status) {
      res.status(400).json({ success: false, error: 'pay_status is required' });
      return;
    }

    const validStatuses = ['pay_pending', 'completed', 'advance'];
    if (!validStatuses.includes(pay_status)) {
      res.status(400).json({ success: false, error: `pay_status must be one of: ${validStatuses.join(', ')}` });
      return;
    }

    if (pay_status === 'advance' && (!advance_amount || advance_amount <= 0)) {
      res.status(400).json({ success: false, error: 'advance_amount must be a positive number when pay_status is advance' });
      return;
    }

    const updateData: any = {
      pay_status,
      advance_amount: pay_status === 'advance' ? advance_amount : null
    };

    const { data, error } = await (supabase.from as any)('marketing_responses')
      .update(updateData)
      .eq('id', id)
      .select()
      .single();

    if (error) throw error;
    res.status(200).json({ success: true, data });
  } catch (error) {
    handleError(res, error, 'Failed to update pay status');
  }
};

export const deleteMarketingResponse = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { error } = await supabase
      .from('marketing_responses')
      .delete()
      .eq('id', id);

    if (error) throw error;
    res.status(200).json({ success: true, message: 'Deleted successfully' });
  } catch (error) {
    handleError(res, error, 'Failed to delete marketing response');
  }
};
