using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Media;
using Microsoft.Win32;

namespace SignTool;

public partial class MainWindow : Window
{
    private string? _f;
    private bool _b;
    private int _lv = 2;

    public MainWindow()
    {
        InitializeComponent();
        _Q._h += _OnProgress;
        UpdateLevelUI();
        _CP();
    }

    private void _OnProgress(object? s, _P e)
        => Dispatcher.Invoke(() => _L(e._m, e._e));

    private string _LV() => _lv == 3 ? "L3" : "L2";

    private void UpdateLevelUI()
    {
        var active = new SolidColorBrush(Color.FromRgb(0, 120, 212));
        var inactive = new SolidColorBrush(Color.FromRgb(0xDD, 0xDD, 0xDD));
        BdrL2.BorderBrush = _lv == 2 ? active : inactive;
        BdrL3.BorderBrush = _lv == 3 ? active : inactive;
        _CP();
    }

    private void _CP()
    {
        var saved = _C._Get(_LV());
        if (saved != null) { PwBox.Password = saved; SavePwCheck.IsChecked = true; }
    }

    private void OnL2Click(object s, MouseButtonEventArgs e) { _lv = 2; UpdateLevelUI(); }
    private void OnL3Click(object s, MouseButtonEventArgs e) { _lv = 3; UpdateLevelUI(); }

    private void OnDropZoneClick(object s, MouseButtonEventArgs e)
    {
        var dlg = new OpenFileDialog
        {
            Filter = "归档文件 (*.tgz;*.tar.gz;*.tar;*.zip)|*.tgz;*.tar.gz;*.tar;*.zip|所有文件 (*.*)|*.*"
        };
        if (dlg.ShowDialog() == true)
            _SF(dlg.FileName);
    }

    private void OnDragOver(object s, DragEventArgs e)
    {
        if (e.Data.GetDataPresent(DataFormats.FileDrop))
            e.Effects = DragDropEffects.Copy;
        else
            e.Effects = DragDropEffects.None;
        e.Handled = true;
    }

    private void OnDrop(object s, DragEventArgs e)
    {
        if (e.Data.GetDataPresent(DataFormats.FileDrop) && e.Data.GetData(DataFormats.FileDrop) is string[] files && files.Length > 0)
            _SF(files[0]);
    }

    private void _SF(string path)
    {
        _f = path;
        var fi = new FileInfo(path);
        DropHint.Text = fi.Name;
        DropSub.Text = $"{fi.Length / 1024.0:F1} KB";
        FileInfoText.Text = $"已选择: {fi.Name}  ({fi.Length / 1024.0:F1} KB)";
        FileInfoBorder.Visibility = Visibility.Visible;
        SignBtn.IsEnabled = true;
    }

    private void _L(string msg, bool err = false)
    {
        Dispatcher.Invoke(() =>
        {
            LogBorder.Visibility = Visibility.Visible;
            var run = new Run(msg + "\n")
            {
                Foreground = err ? new SolidColorBrush(Colors.IndianRed) : new SolidColorBrush(Color.FromRgb(0xE0, 0xE0, 0xE0))
            };
            LogText.Inlines.Add(run);
            LogScroll.ScrollToEnd();
        });
    }

    private async void OnSignClick(object s, RoutedEventArgs e)
    {
        if (_b) return;
        if (string.IsNullOrEmpty(_f)) { _L("选择文件", true); return; }
        var apiKey = PwBox.Password;
        if (string.IsNullOrEmpty(apiKey)) { _L("请输入 API 密钥", true); return; }

        if (SavePwCheck.IsChecked == true) _C._Save(_LV(), apiKey);
        else _C._Delete(_LV());

        _b = true; SignBtn.IsEnabled = false; SignBtn.Content = "签名中...";
        LogText.Inlines.Clear(); LogBorder.Visibility = Visibility.Visible;

        try
        {
            var r = await Task.Run(() => _S._Sign(_f!, _LV(), apiKey));
            if (r._ok) { _L("完成!"); _L(r._out ?? ""); SignBtn.Content = "完成"; }
            else { _L(r._err ?? "失败", true); SignBtn.Content = "重试"; }
        }
        catch (Exception ex) { _L(ex.Message, true); SignBtn.Content = "重试"; }

        SignBtn.IsEnabled = true; _b = false;
    }
}
