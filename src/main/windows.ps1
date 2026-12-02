$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
    $inputText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:JARVIS_WINDOW_INPUT))
    $request = ConvertFrom-Json -InputObject $inputText
    if ($request.action -eq 'volume') {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class JarvisAudio {
    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Devices {
        void EnumAudioEndpoints(int flow, uint mask, out IntPtr list);
        void GetDefaultAudioEndpoint(int flow, int role, out Device device);
    }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Device {
        void Activate(ref Guid iid, uint clsctx, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object instance);
    }
    [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface EndpointVolume {
        void RegisterControlChangeNotify(IntPtr callback);
        void UnregisterControlChangeNotify(IntPtr callback);
        void GetChannelCount(out uint count);
        void SetMasterVolumeLevel(float db, IntPtr context);
        void SetMasterVolumeLevelScalar(float scalar, IntPtr context);
        void GetMasterVolumeLevel(out float db);
        void GetMasterVolumeLevelScalar(out float scalar);
        void SetChannelVolumeLevel(uint channel, float db, IntPtr context);
        void SetChannelVolumeLevelScalar(uint channel, float scalar, IntPtr context);
        void GetChannelVolumeLevel(uint channel, out float db);
        void GetChannelVolumeLevelScalar(uint channel, out float scalar);
        void SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, IntPtr context);
        void GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
    }
    public class AudioState { public int Percent; public bool Muted; }
    public static AudioState Apply(string command) {
        var type = Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"));
        var devices = (Devices)Activator.CreateInstance(type);
        Device device = null;
        object instance = null;
        try {
            devices.GetDefaultAudioEndpoint(0, 1, out device);
            Guid iid = typeof(EndpointVolume).GUID;
            device.Activate(ref iid, 23, IntPtr.Zero, out instance);
            var volume = (EndpointVolume)instance;
            float scalar;
            bool muted;
            volume.GetMute(out muted);
            volume.GetMasterVolumeLevelScalar(out scalar);
            if (command == "mute" || command == "unmute" || command == "toggle") {
                bool target = command == "mute" || (command == "toggle" && !muted);
                if (target != muted) volume.SetMute(target, IntPtr.Zero);
                volume.GetMute(out muted);
                if (muted != target) throw new InvalidOperationException("Mute state was not confirmed");
            } else if (command == "up" || command == "down") {
                float target = Math.Max(0, Math.Min(1, scalar + (command == "up" ? .08f : -.08f)));
                volume.SetMasterVolumeLevelScalar(target, IntPtr.Zero);
                volume.GetMasterVolumeLevelScalar(out scalar);
            } else if (command.StartsWith("set:", StringComparison.Ordinal)) {
                int percent;
                if (!Int32.TryParse(command.Substring(4), out percent) || percent < 0 || percent > 100)
                    throw new ArgumentOutOfRangeException("command");
                volume.SetMasterVolumeLevelScalar(percent / 100f, IntPtr.Zero);
                volume.GetMasterVolumeLevelScalar(out scalar);
                if (Math.Abs(scalar * 100 - percent) > 2) throw new InvalidOperationException("Volume was not confirmed");
            }
            return new AudioState { Percent=(int)Math.Round(scalar*100), Muted=muted };
        } finally {
            if (instance != null) Marshal.ReleaseComObject(instance);
            if (device != null) Marshal.ReleaseComObject(device);
            Marshal.ReleaseComObject(devices);
        }
    }
}
'@
        if ($request.argument -notmatch '^(mute|unmute|toggle|up|down|status|set:(?:[0-9]|[1-9][0-9]|100))$') { throw 'Укажи громкость от 0 до 100 процентов.' }
        try { $audio = [JarvisAudio]::Apply([string]$request.argument) }
        catch { throw 'Не удалось получить состояние звука Windows.' }
        $text = if ($audio.Muted) { "Звук выключен. Громкость $($audio.Percent)%." } else { "Звук включён. Громкость $($audio.Percent)%." }
        @{text=$text} | ConvertTo-Json -Compress
        exit
    }
    if ($request.action -eq 'launch_installed') {
        $apps = @(Get-StartApps | Where-Object { $_.Name -eq $request.argument })
        if ($apps.Count -ne 1) { throw 'Укажи точное название приложения из меню Пуск.' }
        Start-Process -FilePath (Join-Path $env:SystemRoot 'explorer.exe') -ArgumentList ('"shell:AppsFolder\' + $apps[0].AppID + '"')
        @{text='Передал Windows команду запуска приложения из меню Пуск.'} | ConvertTo-Json -Compress
        exit
    }
    $native = @'
using System;
using System.Runtime.InteropServices;
public static class JarvisUI {
    public delegate bool WindowVisitor(IntPtr hwnd, IntPtr data);
    [DllImport("user32.dll")] public static extern bool EnumWindows(WindowVisitor visitor, IntPtr data);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, System.Text.StringBuilder text, int length);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    public class Window { public IntPtr Handle; public int ProcessId; public string Title; }
    public static Window[] List() {
        var windows = new System.Collections.Generic.List<Window>();
        EnumWindows(delegate(IntPtr hwnd, IntPtr data) {
            if (!IsWindowVisible(hwnd)) return true;
            var title = new System.Text.StringBuilder(512);
            if (GetWindowText(hwnd, title, title.Capacity) == 0) return true;
            uint pid; GetWindowThreadProcessId(hwnd, out pid);
            windows.Add(new Window { Handle=hwnd, ProcessId=(int)pid, Title=title.ToString() });
            return true;
        }, IntPtr.Zero);
        return windows.ToArray();
    }
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr hwnd, WindowVisitor visitor, IntPtr data);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, System.Text.StringBuilder text, int length);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hwnd, int show);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsChild(IntPtr parent, IntPtr child);
    [DllImport("user32.dll", EntryPoint="GetWindowLongW")] public static extern int GetWindowStyle(IntPtr hwnd,int index);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr hwnd,uint msg,UIntPtr w,IntPtr l,uint flags,uint timeout,out UIntPtr result);
    public static bool ClickButton(IntPtr parent, IntPtr child) {
        UIntPtr result;
        return IsChild(parent,child) && GetForegroundWindow()==parent &&
            SendMessageTimeout(child,0xF5,UIntPtr.Zero,IntPtr.Zero,2,2000,out result)!=IntPtr.Zero;
    }
    [StructLayout(LayoutKind.Sequential)] struct Keyboard { public ushort key, scan; public uint flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct Mouse { public int x,y; public uint data,flags,time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct Payload { [FieldOffset(0)] public Keyboard keyboard; [FieldOffset(0)] public Mouse mouse; }
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public Payload payload; }
    [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] input, int size);
    public static bool Insert(IntPtr window, string text) {
        var input = new Input[text.Length * 2];
        for (int i=0; i<text.Length; i++) {
            input[2*i].type = 1;
            input[2*i].payload.keyboard.scan = text[i];
            input[2*i].payload.keyboard.flags = 4;
            input[2*i+1] = input[2*i];
            input[2*i+1].payload.keyboard.flags |= 2;
        }
        return input.Length > 0 && GetForegroundWindow() == window &&
            SendInput((uint)input.Length, input, Marshal.SizeOf(typeof(Input))) == input.Length;
    }

    /* Browser accessibility methods */
}
'@
    if ($request.action -eq 'youtube_recommendation') {
        Add-Type -AssemblyName Accessibility
        $browserAccessibility = @'
    [DllImport("oleacc.dll")]
    static extern int AccessibleObjectFromWindow(IntPtr window, uint id, ref Guid iid,
        [MarshalAs(UnmanagedType.Interface)] out Accessibility.IAccessible accessible);
    [DllImport("oleacc.dll")]
    static extern int AccessibleChildren(Accessibility.IAccessible parent, int first, int count,
        [Out, MarshalAs(UnmanagedType.LPArray, ArraySubType=UnmanagedType.Struct, SizeParamIndex=2)] object[] children, out int returned);

    private sealed class AccessibleNode {
        internal Accessibility.IAccessible Element;
        internal object Child;
        internal AccessibleNode(Accessibility.IAccessible element, object child) {
            Element=element; Child=child;
        }
        internal int Role { get { var value=Element.get_accRole(Child); return value is int ? (int)value : 0; } }
        internal string Value { get { return Element.get_accValue(Child); } }
        internal bool Visible {
            get { var value=Element.get_accState(Child); return !(value is int) || ((int)value & 0x18001) == 0; }
        }
        internal bool Overlaps(AccessibleNode parent) {
            int x,y,w,h,px,py,pw,ph;
            Element.accLocation(out x,out y,out w,out h,Child);
            parent.Element.accLocation(out px,out py,out pw,out ph,parent.Child);
            return w > 0 && h > 0 && pw > 0 && ph > 0 && x < (long)px+pw &&
                y < (long)py+ph && (long)x+w > px && (long)y+h > py;
        }
        internal void AddChildren(System.Collections.Generic.Queue<AccessibleNode> pending) {
            if (!(Child is int) || (int)Child != 0) return;
            int count=Math.Min(Element.accChildCount,180), returned;
            if (count < 1) return;
            var children=new object[count];
            if (AccessibleChildren(Element,0,count,children,out returned)<0) return;
            for (int i=0;i<returned;i++) {
                var child=children[i] as Accessibility.IAccessible;
                if (child!=null) pending.Enqueue(new AccessibleNode(child,0));
                else if (children[i] is int) pending.Enqueue(new AccessibleNode(Element,children[i]));
            }
        }
    }

    private static readonly System.Collections.Generic.HashSet<IntPtr> detectedRenderers = new System.Collections.Generic.HashSet<IntPtr>();
    private static System.Collections.Generic.Queue<AccessibleNode> BrowserRoots(IntPtr window) {
        var queue=new System.Collections.Generic.Queue<AccessibleNode>();
        var iid=new Guid("618736e0-3c3d-11cf-810c-00aa00389b71");
        Accessibility.IAccessible element;
        EnumChildWindows(window,delegate(IntPtr child, IntPtr unused) {
            var name=new System.Text.StringBuilder(80);
            GetClassName(child,name,name.Capacity);
            if (IsWindowVisible(child) && name.ToString()=="Chrome_RenderWidgetHostHWND") {
                // Chromium detects assistive clients through WM_GETOBJECT and a name query.
                if (detectedRenderers.Add(child)) {
                    UIntPtr response;
                    SendMessageTimeout(child,0x003D,UIntPtr.Zero,(IntPtr)1,2,500,out response);
                }
                if (AccessibleObjectFromWindow(child,unchecked((uint)-4),ref iid,out element)>=0 && element!=null) {
                    try { element.get_accName(0); element.get_accDescription(0); } catch (COMException) {}
                    queue.Enqueue(new AccessibleNode(element,0));
                }
            }
            return queue.Count<8;
        },IntPtr.Zero);
        if (AccessibleObjectFromWindow(window,unchecked((uint)-4),ref iid,out element)>=0 && element!=null)
            queue.Enqueue(new AccessibleNode(element,0));
        return queue;
    }

    private static AccessibleNode YouTubeDocument(IntPtr window, string path) {
        var pending=BrowserRoots(window);
        for (int i=0;pending.Count>0 && i<300;i++) {
            var node=pending.Dequeue();
            try {
                if (!node.Visible) continue;
                Uri url;
                if (node.Role==15) {
                    node.Element.get_accName(node.Child);
                    if (YouTubeUrl(node.Value,out url) && url.AbsolutePath==path) return node;
                }
                node.AddChildren(pending);
            } catch (COMException) {}
        }
        return null;
    }

    private static bool YouTubeUrl(string value, out Uri url) {
        return Uri.TryCreate(value,UriKind.Absolute,out url) && url.Scheme=="https" &&
            url.IsDefaultPort && url.UserInfo.Length==0 &&
            (url.Host=="www.youtube.com" || url.Host=="youtube.com" || url.Host=="m.youtube.com");
    }

    private static string VideoId(Uri url) {
        var match=System.Text.RegularExpressions.Regex.Match(url.Query,@"[?&]v=([a-zA-Z0-9_-]{11})(?:&|$)");
        return match.Success ? match.Groups[1].Value : null;
    }

    public static string FindYouTubeRecommendation(IntPtr window) {
        var document=YouTubeDocument(window,"/");
        if (document==null) return null;
        var pending=new System.Collections.Generic.Queue<AccessibleNode>();
        document.AddChildren(pending);
        for (int i=0;pending.Count>0 && i<850;i++) {
            var node=pending.Dequeue();
            try {
                if (!node.Visible) continue;
                Uri link;
                if (node.Role==30 && YouTubeUrl(node.Value,out link) && link.AbsolutePath=="/watch" && node.Overlaps(document)) {
                    var video=VideoId(link);
                    if (video!=null) return video;
                }
                node.AddChildren(pending);
            } catch (COMException) {}
        }
        return null;
    }

'@
        Add-Type -ReferencedAssemblies 'System.dll','System.Core.dll','Accessibility.dll' -TypeDefinition ($native.Replace('/* Browser accessibility methods */',$browserAccessibility))
    } else {
        Add-Type -TypeDefinition $native
    }
    function Get-Windows {
        $processes = @{}
        foreach ($entry in [JarvisUI]::List()) {
            if ($entry.ProcessId -eq $request.assistantPid) { continue }
            if (!$processes.ContainsKey($entry.ProcessId)) {
                $processes[$entry.ProcessId] = Get-Process -Id $entry.ProcessId -ErrorAction SilentlyContinue
            }
            $process = $processes[$entry.ProcessId]
            if ($process -and $process.ProcessName -notmatch '^(ShellExperienceHost|TextInputHost)$') {
                [pscustomobject]@{ ProcessName=$process.ProcessName; Id=$entry.ProcessId; MainWindowTitle=$entry.Title; MainWindowHandle=$entry.Handle }
            }
        }
    }
    $windows = @(Get-Windows)
    if ($request.action -eq 'youtube_recommendation') {
        $wait = $request.argument -eq 'wait'
        $seconds = if ($wait) { 7 } else { 1.2 }
        $until = [DateTime]::UtcNow.AddSeconds($seconds)
        do {
            $browsers = @($windows | Where-Object {
                $_.ProcessName -in @('msedge','chrome','brave','vivaldi','firefox','opera','chromium','browser','waterfox') -and
                $_.MainWindowTitle -match '\bYouTube\b' -and ![JarvisUI]::IsIconic($_.MainWindowHandle)
            } | Select-Object -First 4)
            foreach ($browser in $browsers) {
                $browserHandle = $browser.MainWindowHandle
                $video = [JarvisUI]::FindYouTubeRecommendation($browserHandle)
                if (!$video) { continue }
                @{text=$video} | ConvertTo-Json -Compress
                exit
            }
            Start-Sleep -Milliseconds 400
            $windows = @(Get-Windows)
        } while ([DateTime]::UtcNow -lt $until)
        @{text='not_found'} | ConvertTo-Json -Compress
        exit
    }
    if ($request.action -eq 'window_list') {
        $names = @($windows | Select-Object -First 24 | ForEach-Object { "$($_.ProcessName) | $($_.MainWindowTitle)" })
        if (!$names.Count) { $names = @('Нет открытых окон.') }
        @{text = $names -join "`n"} | ConvertTo-Json -Compress
        exit
    }

    $aliases = @{ 'блокнот'='notepad'; 'блокноте'='notepad'; 'калькулятор'='calculatorapp'; 'калькуляторе'='calculatorapp'; 'calculator'='calculatorapp'; 'проводник'='explorer'; 'проводнике'='explorer'; 'параметры'='systemsettings'; 'windows_settings'='systemsettings'; 'браузер edge'='msedge'; 'хром'='chrome'; 'хроме'='chrome' }
    $requested = ([string]$request.target).Trim()
    $target = $requested
    if ($aliases.ContainsKey($target)) { $target = $aliases[$target] }
    function Find-Target($candidates) {
        $exact = @($candidates | Where-Object { $_.ProcessName -eq $target -or $_.MainWindowTitle -eq $requested })
        if ($exact.Count) { return $exact }
        return @($candidates | Where-Object { $_.MainWindowTitle.IndexOf($requested,[StringComparison]::OrdinalIgnoreCase) -ge 0 })
    }
    $matches = @(Find-Target $windows)
    if (!$matches.Count -and $request.action -in @('ui_type','ui_click','ui_key','ui_inspect')) {
        for ($attempt=0; !$matches.Count -and $attempt -lt 8; $attempt++) {
            Start-Sleep -Milliseconds 180
            $windows = @(Get-Windows)
            $matches = @(Find-Target $windows)
        }
    }
    if ($matches.Count -ne 1) { throw 'Укажи точный заголовок одного открытого окна.' }
    $window = $matches[0]
    $handle = $window.MainWindowHandle
    if ($request.action -eq 'window_handle') {
        if ([JarvisUI]::IsIconic($handle)) {
            [void][JarvisUI]::ShowWindowAsync($handle,9)
            for ($n=0; $n -lt 8 -and [JarvisUI]::IsIconic($handle); $n++) { Start-Sleep -Milliseconds 50 }
        }
        if ([JarvisUI]::IsIconic($handle)) { throw 'Не удалось восстановить окно для снимка.' }
        @{text=$handle.ToInt64().ToString()} | ConvertTo-Json -Compress
        exit
    }
    if ($request.action -eq 'window_state') {
        $states = @{minimize=6;maximize=3;restore=9}
        if (!$states.ContainsKey([string]$request.argument)) { throw 'Неизвестное состояние окна.' }
        function Test-WindowState {
            switch ($request.argument) {
                'minimize' { return [JarvisUI]::IsIconic($handle) }
                'maximize' { return [JarvisUI]::IsZoomed($handle) -and ![JarvisUI]::IsIconic($handle) }
                'restore' { return ![JarvisUI]::IsZoomed($handle) -and ![JarvisUI]::IsIconic($handle) }
            }
        }
        if (!(Test-WindowState)) {
            if ($request.argument -eq 'restore' -and [JarvisUI]::IsIconic($handle)) {
                [void][JarvisUI]::ShowWindowAsync($handle,9)
                for ($n=0; $n -lt 6 -and [JarvisUI]::IsIconic($handle); $n++) { Start-Sleep -Milliseconds 40 }
            }
            [void][JarvisUI]::ShowWindowAsync($handle,$states[[string]$request.argument])
            for ($n=0; $n -lt 10 -and !(Test-WindowState); $n++) { Start-Sleep -Milliseconds 40 }
        }
        if (!(Test-WindowState)) { throw 'Windows не подтвердила состояние окна.' }
        $descriptions = @{minimize='Свернул';maximize='Развернул';restore='Восстановил'}
        @{text="$($descriptions[[string]$request.argument]) окно «$($window.MainWindowTitle)»."} | ConvertTo-Json -Compress
        exit
    }
    if ($request.action -in @('window_focus','ui_key','ui_type')) {
        if ([JarvisUI]::IsIconic($handle)) {
            [void][JarvisUI]::ShowWindowAsync($handle,9)
            for ($n=0; $n -lt 5 -and [JarvisUI]::IsIconic($handle); $n++) { Start-Sleep -Milliseconds 40 }
        }
        if ([JarvisUI]::GetForegroundWindow() -ne $handle) {
            [void][JarvisUI]::SetForegroundWindow($handle)
            for ($n=0; $n -lt 4 -and [JarvisUI]::GetForegroundWindow() -ne $handle; $n++) {
                Start-Sleep -Milliseconds 40
            }
        }
        if ([JarvisUI]::GetForegroundWindow() -ne $handle -and @($windows | Where-Object Id -eq $window.Id).Count -eq 1) {
            $controller = New-Object -ComObject WScript.Shell
            [void]$controller.AppActivate([int]$window.Id)
            Start-Sleep -Milliseconds 70
        }
        if ([JarvisUI]::GetForegroundWindow() -ne $handle) { throw 'Windows не дала переключиться на это окно. Выведи его на передний план и повтори команду.' }
    }
    if ($request.action -eq 'window_focus') {
        @{text='Переключился на окно.'} | ConvertTo-Json -Compress
        exit
    }
    if ($request.action -eq 'ui_key') {
        $shortcuts = @{ 'escape'='{ESC}'; 'tab'='{TAB}'; 'shift+tab'='+{TAB}'; 'ctrl+f'='^f'; 'ctrl+a'='^a'; 'ctrl+t'='^t'; 'ctrl+tab'='^{TAB}'; 'pageup'='{PGUP}'; 'pagedown'='{PGDN}' }
        if (!$shortcuts.ContainsKey([string]$request.argument)) { throw 'Это сочетание клавиш недоступно.' }
        Add-Type -AssemblyName System.Windows.Forms
        if ([JarvisUI]::GetForegroundWindow() -ne $handle) { throw 'Активное окно изменилось.' }
        [Windows.Forms.SendKeys]::SendWait($shortcuts[[string]$request.argument])
        @{text='Передал сочетание клавиш выбранному окну.'} | ConvertTo-Json -Compress
        exit
    }

    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    $root = [Windows.Automation.AutomationElement]::FromHandle($handle)
    if (!$root) { throw 'Это окно не предоставило элементы интерфейса.' }
    function Get-ControlRole($info) {
        $role = $info.ControlType.ProgrammaticName.Split('.')[-1]
        if ($role -eq 'Pane') {
            if ($info.ClassName -match '^(WindowsForms\d+\.)?BUTTON(\.|$)') { return 'Button' }
            if ($info.ClassName -match '^(WindowsForms\d+\.)?EDIT(\.|$)') { return 'Edit' }
        }
        return $role
    }
    function Test-Password($info) {
        return $info.IsPassword -or ((Get-ControlRole $info) -eq 'Edit' -and $info.NativeWindowHandle -and ([JarvisUI]::GetWindowStyle([IntPtr]$info.NativeWindowHandle,-16) -band 0x20))
    }
    $walker = [Windows.Automation.TreeWalker]::ControlViewWalker
    $queue = [Collections.Generic.Queue[Windows.Automation.AutomationElement]]::new()
    $queue.Enqueue($root)
    $items = @()
    for ($visited=0; $request.action -ne 'ui_type' -and $queue.Count -gt 0 -and $visited -lt 240; $visited++) {
        $element = $queue.Dequeue()
        $info = $element.Current
        if (!(Test-Password $info) -and !$info.IsOffscreen -and $info.IsEnabled) { $items += $element }
        $child = $walker.GetFirstChild($element)
        for ($count=0; $child -and $count -lt 60; $count++) {
            $queue.Enqueue($child)
            $child=$walker.GetNextSibling($child)
        }
    }
    switch ($request.action) {
        'ui_inspect' {
            $names = @($items | Where-Object { ($_.Current.Name -or $_.Current.AutomationId) -and (Get-ControlRole $_.Current) -in @('Button','MenuItem','TabItem','CheckBox','ComboBox','Edit','Hyperlink','RadioButton','ListItem') } | Select-Object -First 35 | ForEach-Object {
                $info = $_.Current
                $id = if ($info.AutomationId -match '^[a-zA-Z0-9_.:-]+$') { " [#$($info.AutomationId)]" } else { '' }
                "$(Get-ControlRole $info): $($info.Name)$id"
            })
            if (!$names.Count) { $names = @('Окно не показало доступные элементы управления.') }
            @{text=$names -join "`n"} | ConvertTo-Json -Compress
        }
        'ui_click' {
            $label = [string]$request.argument
            $controlId = if ($label -match '^#[a-zA-Z0-9_.:-]+$') { $label.Substring(1) } elseif ($target -eq 'calculatorapp' -and $label -match '^\d$') { "num${label}Button" } else { '' }
            $buttons = @($items | Where-Object {
                $info = $_.Current
                (Get-ControlRole $info) -in @('Button','MenuItem','Hyperlink','TabItem','CheckBox','RadioButton','ListItem') -and
                    $(if ($controlId) { $info.AutomationId -eq $controlId } else { $info.Name -eq $label })
            })
            if ($buttons.Count -ne 1) { throw 'Элемент с этим названием не найден или их несколько.' }
            $pattern = $null
            if ($buttons[0].TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) { $pattern.Invoke() }
            elseif ($buttons[0].TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern,[ref]$pattern)) { $pattern.Select() }
            elseif ($buttons[0].TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern,[ref]$pattern)) { $pattern.Toggle() }
            elseif ($buttons[0].Current.ClassName -match '^(WindowsForms\d+\.)?BUTTON(\.|$)' -and [JarvisUI]::ClickButton($handle,[IntPtr]$buttons[0].Current.NativeWindowHandle)) {}
            else { throw 'Приложение не поддерживает нажатие этого элемента.' }
            @{text="Передал нажатие «$label» выбранному окну."} | ConvertTo-Json -Compress
        }
        'ui_type' {
            $focus = [Windows.Automation.AutomationElement]::FocusedElement
            $ancestor = $focus
            for ($n=0; $ancestor -and $n -lt 64; $n++) {
                if ([Windows.Automation.Automation]::Compare($ancestor,$root)) { break }
                $ancestor = [Windows.Automation.TreeWalker]::RawViewWalker.GetParent($ancestor)
            }
            if (!$ancestor -or ![Windows.Automation.Automation]::Compare($ancestor,$root) -or (Test-Password $focus.Current) -or !$focus.Current.IsEnabled -or (Get-ControlRole $focus.Current) -notin @('Edit','Document')) { throw 'Поставь курсор в текстовое поле указанного окна.' }
            $value = $null
            if ($focus.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$value) -and $value.Current.IsReadOnly) { throw 'Это поле доступно только для чтения.' }
            $literal = ([string]$request.argument).Replace("`r`n","`n").Replace("`n","`r")
            if (![JarvisUI]::Insert($handle,$literal)) { throw 'Windows не приняла ввод в выбранное окно.' }
            @{text='Передал текст выбранному полю.'} | ConvertTo-Json -Compress
        }
        default { throw 'Неизвестное действие.' }
    }
} catch {
    @{error=$_.Exception.Message} | ConvertTo-Json -Compress
}
