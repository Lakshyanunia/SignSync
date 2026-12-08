import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const supabaseUrl = "https://yspnhpwdwjysnvifxpxm.supabase.co";
const supabasePublishableKey = "sb_publishable_VJqzQsEvSaGXIgdaZJrqAw_gDOVqlCx";

export const supabase = createClient(supabaseUrl, supabasePublishableKey);
